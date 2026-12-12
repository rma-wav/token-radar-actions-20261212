# token-radar-actions-20261212

[![make.fun](https://make.fun/badge/token-radar-01/rma-wav/token-radar-actions-20261212/rank.svg)](https://make.fun/bounty/token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/rma-wav/token-radar-actions-20261212/reward.svg)](https://make.fun/bounty/token-radar-01)
[![make.fun](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)

**Farm ten. Watch the rest.** A decision-first token launch radar: the ten
actions worth taking this week, what each token would plausibly be worth, and
an honest grade of how far those numbers can be trusted.

## What is different here

Most radars hand you a dense board and leave the decision to you. This one
leads with the decision:

- **Top 10 actions this week**, ranked by an action score (value percentile,
  momentum, age fit, chain breadth, size, minus explicit risk penalties) with
  a plain verdict per protocol: Start now, Probe small, or Watch only.
- **A validated value model.** `log10(implied)` is fit by ridge regression on
  the protocols whose token already trades (TVL, clipped 7-day change, age),
  then graded by exact leave-one-out cross-validation against those same
  protocols and compared with the naive median market-cap/TVL multiple. The
  page prints the median error factor, the within-3x share, and widens every
  value into a range by that error. It also says plainly what it is not: the
  sealed snapshot holds one date and no launch outcomes, so no launch
  backtest can be computed from it honestly.
- **Sensitivity, not false precision.** Each row carries its rank range across
  three perturbed scenarios (growth removed, age removed, naive multiple).
- **Alerts and eligibility.** Falling TVL, thin TVL, single chain, missing
  data and old-and-tokenless counts up front; a five-point eligibility
  checklist in every detail view.
- **The full board underneath**: every eligible pre-token protocol (the
  watchlist rule applied to the whole snapshot, not only above the $50M
  floor), sortable, filterable, each row opening a detail view with a costed
  six-step farm plan and a kill rule. Protocols whose token already trades
  never enter the board; they only teach and grade the model.

Nothing here promises a token, points, or a date. The snapshot records no
token for these protocols; that is evidence, not proof, and the first farm
step is always to verify.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input /input/snapshot.json
```

Node 22 standard library only; nothing to install. The dashboard in
`dashboard/` renders `out/data.js` with no network. Two runs write identical
bytes: no clock, no network, no randomness.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
