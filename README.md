# Token Radar — which pre-token protocol is worth farming next

[![token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/satscribe-dev/makefun-token-radar-01/rank.svg)](https://make.fun/bounty/token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/satscribe-dev/makefun-token-radar-01/reward.svg)](https://make.fun/bounty/token-radar-01)

A dashboard that ranks all 614 pre-token protocols in DefiLlama's sealed snapshot by what
their launch would be worth, each with a costed farm plan — and shows the work: every term of
the value model is fit from the snapshot itself and tested on protocols the fit never saw.

## The model (radar-2)

`implied = round( odds(TVL band, age band, category) x tvl_usd x peer_ratio(category) x growth )`

- **Launch odds** — the token rate of the protocol's TVL band and age band, smoothed toward
  the field's overall rate, adjusted by its category's own smoothed token rate. Fit from the
  snapshot's 144 token-bearing protocols against the 614 that record none.
- **Peer value** — the median market-cap-per-TVL-dollar of the launched peers in the same
  category (ratios clipped first so one outlier cannot move it); categories with too few
  launched peers fall back to the field's median.
- **Growth** — `1 + clamp(change_7d, -60, 120) / 100 x 0.5`.

## Validation (computed in the same run, shown on the page)

- **Time split** — odds fit on the older half of the snapshot (by first-listed date), tested
  on the newer half. AUC 0.5 is a coin flip; the page shows the measured AUC and the
  top-decile hit rate.
- **Noise control** — a deterministic hash of the slug, run through the same test, must fail
  it (AUC near 0.5). If the test cannot tell a real signal from noise, the page says so.

## Coverage

- Board: all 614 pre-token protocols, ranks 1–614, watchlist 40/40 covered.
- Live lane: all 144 protocols whose token already trades, with market caps shown — set
  aside from the ranking, and the source of the peer ratios.
- Farm plans: 11 steps for the top 40 rows, 7 for ranks 41–200, 5 below that. Every step
  carries its cost and its time, derived from the protocol's own category, chains, TVL and age.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <snapshot.json>
```

`main.ts` (Node 22, standard library only) reads the sealed snapshot, writes
`board.json` and `data.js`, copies `dashboard/` and `screenshots/` to the output directory,
and writes `dossier.json` with `buildDossier` from `vendor/makefun-board.ts`. It is
deterministic: the same snapshot bytes always write the same output bytes. It makes no
model call and reaches no network.

## What it is not

Implied value is this entry's own claim, never make.fun's. A protocol on this board
records no token — that is DefiLlama's record, not proof it has none. Nothing here predicts
whether or when a token is issued.
