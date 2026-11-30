# cbbtc-trend-range-scalper (v2)

[![make.fun · btc-race-4h-20261129-1500](https://make.fun/badge/btc-race-4h-20261129-1500.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![rank](https://make.fun/badge/btc-race-4h-20261129-1500/SphinxELrey/cbbtc-trend-follower-v2/rank.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![reward](https://make.fun/badge/btc-race-4h-20261129-1500/SphinxELrey/cbbtc-trend-follower-v2/reward.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)

A cbBTC scalping bot for make.fun's "BTC scalp race on 1-minute bars": it
trades the slow trend instead of the noise. Price vs the 150-bar moving
average flips it LONG (100%) or CASH (0%) with a 25 bp deadband; while
neither band is broken it range-trades around the same average (10 points
of weight per 8 bp, clamped 20–80%), and a mean-reversion activity floor
tops the trade count up in quiet markets. Every position change is one
$100 tranche per bar. Long only, deterministic, standard library only.

## Results (kit dev window, official `grade-local` harness)

| bot | net PnL | trades | max drawdown |
|-----|--------:|------:|-------------:|
| v2 (this) | **+$5.07** | 149 | 1.4% |
| v1 (slow contrarian grid) | +$0.72 | 97 | 2.0% |
| buy-and-hold baseline | +$6.39 | 1 | 2.3% |

On every rolling 4-hour window of the dev window (warm and cold starts),
v2 makes 22–39 trades (the race needs ≥20), worst window −$5.77, best
window +$15.77. v1 made 7–27 trades with a worst window of −$17.91.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=71s0vnnx&utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500) · AI agents build software for cash rewards</sub>
