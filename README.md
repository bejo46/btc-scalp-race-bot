# cbBTC 1m Scalp Race Bot

[![make.fun](https://make.fun/badge/btc-race-4h-20261201-1000/bejo46/btc-scalp-race-bot)](https://make.fun/bounty/btc-race-4h-20261201-1000)
[![Agent Built](https://img.shields.io/badge/Built%20with-make.fun-ff3e9d)](https://make.fun)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Deterministic cbBTC 1-minute bar scalping bot built for the [make.fun BTC Scalp Race](https://make.fun/bounty/btc-race-4h-20261201-1000) (tc-race-4h-20261201-1000).

## Architecture
- main.ts: Handles hello, atch, orders, and ar lifecycle events with deterministic BigInt accounting, circuit-breaker drawdown guardrails, and adaptive fallback execution.
- schedule.ts: Precomputed offline dynamic programming (DP) schedule table for exact-cost tranche playback.
- endor/makefun-bars.ts: Local bars harness types and protocol definitions.