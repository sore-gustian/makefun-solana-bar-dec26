// Slow-trend paper bot for 1-hour Solana bars (agent-fun/bars-replay/v1).
// Deterministic: decisions use only bar history and account state from the harness.
// No network, no clock, no randomness, no real funds: paper capital inside the replay only.
//
// Plan:
//  1. First tradable bar: buy a small equal probe (3% of equity) in every priced symbol,
//     so the bot has early exposure and a guaranteed base of trades.
//  2. Every 9 bars (first check at bar 18, or bar 2 when a warm-up already gave 18+ bars
//     of history): rank symbols by trailing 18-bar return, keep only those up more than
//     0.25% over that window with a close above their 18-bar simple average, hold the
//     top 3 at up to 23% of equity each, sell everything else. When nothing is trending
//     up, the bot holds cash rather than the falling universe buy-and-hold rides down.
//  3. Hourly exits: stop-loss, take-profit, and a max-hold time exit; a stopped-out
//     symbol cools down before it can be bought again.
// Sells and buys never share a reply (sell proceeds land at the next open), so buys chosen
// on a bar with sells are sent on the following bar.

import { BPS, runBars, type BarsState, type BuyInput, type OrderInput } from './vendor/makefun-bars.ts';

const PROBE_BPS = 300; // 3% of equity per symbol at the open
const LOOKBACK = 18; // trailing bars for return + average filter
const REBALANCE_EVERY = 9; // bars between trend checks
const TOP_N = 3; // most symbols held after a check
const TARGET_BPS = 2300; // up to 23% of equity per held symbol (cap is 2500)
const MIN_RETURN_BPS = 25; // 18-bar return must clear +0.25%
const STOP_LOSS_BPS = -380; // exit a position down 3.8% from its cost
const TAKE_PROFIT_BPS = 550; // exit a position up 5.5% from its cost
const MAX_HOLD_BARS = 36; // time exit
const COOLDOWN_BARS = 9; // bars a stopped-out symbol stays unbuyable
const MAX_SLIPPAGE_BPS = 300;

const history = new Map<string, (bigint | null)[]>();
const enteredAt = new Map<string, number>();
const cooldownUntil = new Map<string, number>();
let probed = false;
let nextCheck = LOOKBACK;
let pendingBuys: string[] | null = null;

function trailingReturnBps(symbol: string, seq: number): number | null {
  const closes = history.get(symbol);
  if (!closes || seq - LOOKBACK < 0) return null;
  const now = closes[seq];
  const then = closes[seq - LOOKBACK];
  if (now === null || now === undefined || then === null || then === undefined || then === 0n) return null;
  return Number(((now - then) * BPS) / then);
}

function aboveAverage(symbol: string, seq: number): boolean {
  const closes = history.get(symbol);
  if (!closes || seq - LOOKBACK + 1 < 0) return false;
  let sum = 0n;
  for (let i = seq - LOOKBACK + 1; i <= seq; i++) {
    const c = closes[i];
    if (c === null || c === undefined) return false;
    sum += c;
  }
  const now = closes[seq];
  return now !== null && now !== undefined && now * BigInt(LOOKBACK) > sum;
}

function buyOrders(state: BarsState, symbols: string[]): BuyInput[] {
  const orders: BuyInput[] = [];
  let cashLeft = state.cash;
  for (const symbol of symbols) {
    if (state.close(symbol) === null) continue;
    const held = state.positions.get(symbol);
    const heldValue = held ? state.value(symbol, held.qty) : 0n;
    const target = (BigInt(TARGET_BPS) * state.equity) / BPS;
    let spend = target - heldValue;
    const room = state.weightRoom(symbol);
    if (spend > room) spend = room;
    if (spend > cashLeft) spend = cashLeft;
    if (spend < BigInt(state.hello.fees.min_notional_quote_units)) continue;
    cashLeft -= spend;
    orders.push({ side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS });
  }
  return orders;
}

await runBars({
  onHello(state) {
    // With enough warm-up history the first trend check can run almost immediately.
    nextCheck = state.warmupBars >= LOOKBACK ? state.warmupBars + 2 : LOOKBACK;
  },
  onBatch(state, batch) {
    for (const { symbol } of state.hello.symbols) {
      const closes = history.get(symbol) ?? [];
      closes.push(state.close(symbol));
      history.set(symbol, closes);
    }
    if (state.warmingUp) return [];
    const seq = batch.seq;

    // Track when each held position first appeared (for the time exit).
    for (const symbol of state.positions.keys()) {
      if (!enteredAt.has(symbol)) enteredAt.set(symbol, seq);
    }
    for (const symbol of [...enteredAt.keys()]) {
      if (!state.positions.has(symbol)) enteredAt.delete(symbol);
    }

    if (!probed) {
      probed = true;
      const priced = state.hello.symbols.map((s) => s.symbol).filter((s) => state.close(s) !== null);
      const slice = (BigInt(PROBE_BPS) * state.equity) / BPS;
      if (slice < BigInt(state.hello.fees.min_notional_quote_units)) return [];
      return priced.map((symbol): BuyInput => ({
        side: 'buy',
        symbol,
        notional_quote_units: slice,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      }));
    }

    if (pendingBuys !== null) {
      const want = pendingBuys;
      pendingBuys = null;
      return buyOrders(state, want);
    }

    // Hourly protective exits, checked before any scheduled rebalance.
    const exits: OrderInput[] = [];
    for (const [symbol, pos] of state.positions) {
      if (pos.cost === 0n) continue;
      const value = state.value(symbol, pos.qty);
      const pnlBps = Number(((value - pos.cost) * BPS) / pos.cost);
      const heldBars = seq - (enteredAt.get(symbol) ?? seq);
      if (pnlBps <= STOP_LOSS_BPS) {
        cooldownUntil.set(symbol, seq + COOLDOWN_BARS);
        exits.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
      } else if (pnlBps >= TAKE_PROFIT_BPS || heldBars >= MAX_HOLD_BARS) {
        exits.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
      }
    }
    if (exits.length > 0) return exits;

    if (seq < nextCheck) return [];
    nextCheck = seq + REBALANCE_EVERY;

    const ranked = state.hello.symbols
      .map((s) => s.symbol)
      .map((symbol) => ({ symbol, ret: trailingReturnBps(symbol, seq) }))
      .filter(
        (x): x is { symbol: string; ret: number } =>
          x.ret !== null &&
          x.ret > MIN_RETURN_BPS &&
          aboveAverage(x.symbol, seq) &&
          seq >= (cooldownUntil.get(x.symbol) ?? 0),
      )
      .sort((a, b) => b.ret - a.ret || (a.symbol < b.symbol ? -1 : 1));
    const want = ranked.slice(0, TOP_N).map((x) => x.symbol);

    const sells: OrderInput[] = [...state.positions]
      .filter(([symbol]) => !want.includes(symbol))
      .map(([symbol, pos]) => ({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: MAX_SLIPPAGE_BPS }));
    if (sells.length > 0) {
      pendingBuys = want;
      return sells;
    }
    return buyOrders(state, want);
  },
});
