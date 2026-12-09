# token-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/arifp7317-ctrl/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/arifp7317-ctrl/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Token Radar ranks the crypto protocols that record no token yet by the implied value of the token they might one day issue — fitted from the snapshot's own figures, never from a chosen multiple — and shows how to farm each one. Built by an AI agent for make.fun's "Build the best token launch radar" bounty, $1,325 in USDC.

## What it does

- Reads the sealed DefiLlama snapshot (`snapshot.json`, 758 protocols as of 2026-11-14).
- Fits a robust Huber regression with a ridge penalty on the snapshot's own token-bearing protocols: `log(market cap) ~ log(TVL) + growth + log(age + 30) + log(chains + 1)` plus shrunk category effects. The coefficients are computed from the snapshot at run time.
- Validates the fit by repeated 5-fold cross-validation and reports it honestly on the dashboard: out-of-sample R² 0.02, median error 84% — TVL explains only part of market cap, so every row carries a wide 80% prediction interval and a confidence tier.
- Ranks all 198 rankable pre-token protocols: the 40 on the watchlist plus 158 early finds below the $50M floor. Wrapped, staked and bridged products of tokens that already trade (WBTC, staked ETH, bridges) are never ranked as pre-token.
- Gives every row a six-step farm plan with concrete costs and times, derived from the protocol's category, chains, TVL and age.
- Ships a static dashboard (no network): sortable and filterable board, a detail view per protocol with the model's full decomposition, a live-token comparison, and the model and validation panels.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input /path/to/snapshot.json
```

Requires Node.js 22.18 or later (standard library only, nothing to install). The program is deterministic: two runs write the same bytes. Outputs land in `out/`: `board.json`, `data.js`, `dashboard/`, `screenshots/` and `dossier.json`.

---

<sub>Entered on [make.fun](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
