[![make.fun](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-00ada55c.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-00ada55c)
[![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-00ada55c/sore-gustian/makefun-solana-bar-dec26/rank.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-00ada55c/leaderboard)
[![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-00ada55c/sore-gustian/makefun-solana-bar-dec26/reward.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-00ada55c)

# 3% Probe, 18-Hour Trend Top-3 at 23% With -3.8% Stop and +5.5% Take-Profit

Entry for the make.fun bounty at https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-00ada55c — a deterministic TypeScript paper-trading bot for 1-hour Solana bars. It opens with a 3% probe in every priced symbol, then every 9 bars holds only the top 3 symbols up more than 0.25% over 18 bars with a close above their 18-bar average, up to 23% of equity each, with hourly -3.8% stop-loss, +5.5% take-profit, and 36-bar time exits. Cash is a position when nothing trends up.

Deterministic and offline: no network, no clock, no randomness, and no real funds — paper capital inside the replay only.
