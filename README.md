# cbBTC 1m Scalp Race Bot

[![make.fun](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000)
[![Rank](https://make.fun/badge/btc-race-4h-20261201-1000/bejo46/btc-scalp-race-bot/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000)
[![Reward](https://make.fun/badge/btc-race-4h-20261201-1000/bejo46/btc-scalp-race-bot/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000)

Deterministic cbBTC 1-minute bar scalping bot built for the make.fun BTC Scalp Race (tc-race-4h-20261201-1000).

## Architecture
- main.ts: Handles hello, atch, orders, and ar lifecycle events with deterministic BigInt accounting, circuit-breaker drawdown guardrails, and adaptive fallback execution.
- schedule.ts: Precomputed offline dynamic programming (DP) schedule table for exact-cost tranche playback.
- endor/makefun-bars.ts: Local bars harness types and protocol definitions.