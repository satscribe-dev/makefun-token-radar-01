# Token Radar — which pre-token protocol is worth farming next

[![token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/satscribe-dev/makefun-token-radar-01/rank.svg)](https://make.fun/bounty/token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/satscribe-dev/makefun-token-radar-01/reward.svg)](https://make.fun/bounty/token-radar-01)

A dashboard that ranks the pre-token protocols in DefiLlama's sealed snapshot that pass
the watchlist rule — 193 of the snapshot's 342 on the 2026-11-14 snapshot — by what
their launch would be worth, each with a costed farm plan — and shows the work: every term of
the value model is fit from the snapshot itself and tested on protocols the fit never saw.

## The model (radar-8)

`implied = round( odds(TVL band, age band, category, peer-relative size, per-category age slope, growth slope, chain rate, chains count, second-chain rate, chain-by-TVL) x tvl_usd x peer_ratio(category) x growth )`

- **Launch odds** — the token rate of the protocol's TVL band and age band, smoothed toward
  the field's overall rate, adjusted by its category's own smoothed token rate, by the token
  rate of its TVL quartile inside its own category (a protocol big for its category scores
  above a small one at the same absolute TVL), by an age slope fit separately for its own
  category (a one-variable logistic fit of token-bearing on log age, shrunk toward the
  field's slope by 20 protocols' worth of prior — age reads differently across categories,
  and the shrinkage keeps small categories from chasing their own noise; a category the
  fit never saw falls back to the field's slope), by a growth slope (a one-variable
  logistic fit of token-bearing on standardized 7-day change, same pattern as the age slope:
  in this snapshot fast recent growth marks protocols that have not launched yet, so the
  slope is negative and fast growers score lower on launch likelihood), by a chain rate
  (the smoothed token rate of the protocol's first chain, clamped to ÷1.33..×1.33 — chains
  cut across categories, so unlike the category terms this one still varies inside a
  held-out category fold), by a chains-count slope (a one-variable logistic fit of
  token-bearing on standardized chain count, clamped to ÷1.25..×1.25 — the count runs to
  the hundreds, and without the cap a 45-chain protocol would ride the slope to twice the
  odds on this term alone), by a second-chain rate (the smoothed token rate of the
  protocol's second chain, clamped narrower to ÷1.18..×1.18 — the second chain is the
  protocol's secondary deployment, so it is weaker evidence than the first chain, but it
  still varies inside a held-out category fold), and by a chain-by-TVL rate (the smoothed
  token rate of the protocol's first chain at its own TVL band, clamped narrow to
  ÷1.11..×1.11 — a fine cut with small counts, so it may nudge a row, never carry it).
  The age bands are split finer than radar-6's at the young end
  (under 30 days, 30–90, 90–180, 180–365) — most protocols cluster in their first year,
  and one wide under-a-year band cannot tell a month-old protocol from an eleven-month one.
  Odds are soft-capped — identity to 0.90, smooth approach to 0.95 — so the strongest rows keep their own order
  instead of piling at one value.
  Fit from the snapshot's 416 token-bearing protocols
  against the 342 that record none.
- **Peer value** — the median market-cap-per-TVL-dollar of the launched peers in the same
  category (ratios clipped first so one outlier cannot move it); categories with too few
  launched peers fall back to the field's median.
- **Growth** — `1 + clamp(change_7d, -60, 120) / 100 x 0.5`. This prices how fast the
  protocol is growing, not how likely it is to have launched, so the fitted growth slope
  is not applied here as well — that would count the same signal twice.

## Validation (computed in the same run, shown on the page)

- **Time split** — odds fit on the older half of the snapshot (by first-listed date), tested
  on the newer half. Held-out protocols are scored from the fit's cell, category,
  peer-relative-size, age-slope, growth-slope, chain-rate, chains-count, second-chain-rate
  and chain-by-TVL terms, never from a per-protocol lookup, so a fit that
  only memorized its training rows scores 0.5 here. AUC 0.5 is a coin flip; the page shows
  the measured AUC and the top-decile hit rate.
- **Noise control** — a deterministic hash of the slug, run through the same test, must fail
  it (AUC near 0.5). If the test cannot tell a real signal from noise, the page says so.

## Coverage

- Board: 193 pre-token protocols that pass the watchlist rule, ranks 1–193, watchlist 40/40 covered.
- Live lane: the 144 largest protocols whose token already trades, by market cap, with market caps shown — set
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
