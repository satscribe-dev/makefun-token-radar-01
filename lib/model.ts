// Token Radar's value model (radar-8): one snapshot of the protocol universe in, one ranked
// board out. Written from scratch for this entry: the model is fit from the snapshot's own
// figures at run time, never from a hand-kept list of names.
//
// How a protocol is scored:
//   odds        = the fitted chance the protocol records a token one day, from the snapshot
//                 itself: the token rate of its TVL band and age band, smoothed toward the
//                 overall rate, times a category adjustment from the peers' own record,
//                 times a peer-relative-size adjustment (the token rate of its TVL quartile
//                 inside its own category), times an age-slope adjustment (a one-variable
//                 logistic fit of token-bearing on log age, fit separately for each
//                 category and shrunk toward the field's slope — age reads differently
//                 across categories, so one slope for the whole field under-fits both
//                 sides), times a growth-slope adjustment (a one-variable logistic fit
//                 of token-bearing on standardized 7-day change, same pattern as the age
//                 slope: in this snapshot fast recent growth marks protocols that have
//                 not launched yet, so the slope is negative and fast growers score
//                 lower on launch likelihood), times a chain-rate adjustment (the smoothed
//                 token rate of the protocol's first chain — chains cut across categories,
//                 so unlike the category terms this one still varies inside a held-out
//                 category fold), times a chains-count adjustment (a one-variable logistic
//                 fit of token-bearing on how many chains the protocol runs on — a
//                 protocol live on many chains reads differently from a single-chain
//                 one, and the count is a field of its own record), times a second-chain
//                 rate adjustment (the smoothed token rate of the protocol's second
//                 chain, clamped narrower than the first chain's — the second chain is
//                 the protocol's secondary deployment, so it is weaker evidence, but it
//                 still varies inside a held-out category fold), times a chain-by-TVL
//                 adjustment (the smoothed token rate of the protocol's first chain at
//                 its own TVL band — a fine cut of the chain signal, clamped narrow so
//                 it may nudge a row, never carry it).
//   peer_ratio  = the median market-cap-per-TVL-dollar of the token-bearing peers in its
//                 category (winsorized), or the whole field's median where a category has
//                 too few launched peers to speak for itself.
//   growth      = 1 + clamp(change_7d, -60, 120) / 100 x 0.5 — the value-trajectory term
//                 in implied value, kept as a hand-set band on purpose: it prices how fast
//                 the protocol is growing, not how likely it is to have launched, so the
//                 fitted (negative) growth slope is not applied here as well — that would
//                 count the same signal twice.
//   implied     = max(1, round(odds x tvl_usd x peer_ratio x growth))
//
// The board ranks the pre-token protocols that pass the watchlist rule — no token on
// record, and no wrapped, staked or bridged product of one that trades — strongest
// implied value first. The protocols whose token already trades are set aside in the live
// lane with their market caps shown, never mixed into the ranking. The watchlist is the floor:
// all 40 of its slugs are on the board, and the board's other rows are the early ones the radar
// exists to find.
//
// Validation is computed in the same run and written beside the board, so the dashboard can show
// it: a time split (fit on the older half, tested on the newer half) and a noise control (a
// deterministic hash of the slug, which must fail the same test). A model whose checks fail is
// still written out, with the failure visible on the page: the numbers are the entry's claim,
// and a claim that cannot be checked is not a claim.

/** The snapshot's protocol entry: exactly the ten fields the sealed input carries. */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The whole snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** The model's constants, as the dashboard states them. */
export interface ModelConstants {
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  smoothing_prior: number;
  smoothing_alpha: number;
  category_floor: number;
  category_cap: number;
  ratio_clip_low: number;
  ratio_clip_high: number;
  min_peers_for_category: number;
  /** How many TVL quartiles a category's protocols are split into for the peer-relative-size term. */
  rel_quartiles: number;
  /** The chain-rate multiplier is clamped to this band (a reciprocal pair: ÷1.33..×1.33). */
  chain_rate_floor: number;
  chain_rate_cap: number;
  /** The chains-count multiplier is clamped to this band (a reciprocal pair: ÷1.25..×1.25). */
  nchains_floor: number;
  nchains_cap: number;
  /** The second-chain rate multiplier is clamped to this band (a reciprocal pair: ÷1.18..×1.18).
   * Narrower than the first chain's band: the second chain is the protocol's secondary
   * deployment, so it is weaker evidence than the chain the protocol names first. */
  chain2_rate_floor: number;
  chain2_rate_cap: number;
  /** The chain-by-TVL-band multiplier is clamped to this band (a reciprocal pair: ÷1.11..×1.11).
   * Narrow on purpose: the (first chain, TVL band) cell is a fine cut with small counts,
   * so it may nudge a row, never carry it. */
  chain_tvl_floor: number;
  chain_tvl_cap: number;
}

export const MODEL: ModelConstants = {
  growth_weight: 0.5,
  growth_floor: -60,
  growth_cap: 120,
  smoothing_prior: 0.19,
  smoothing_alpha: 20,
  category_floor: 0.5,
  category_cap: 2,
  ratio_clip_low: 0.01,
  ratio_clip_high: 50,
  min_peers_for_category: 3,
  rel_quartiles: 4,
  chain_rate_floor: 0.75,
  chain_rate_cap: 1.33,
  nchains_floor: 0.8,
  nchains_cap: 1.25,
  chain2_rate_floor: 0.85,
  chain2_rate_cap: 1.18,
  chain_tvl_floor: 0.9,
  chain_tvl_cap: 1.11,
};

/** The age-slope fit: fixed gradient-descent steps and step size, so the fit is deterministic. */
const AGE_SLOPE_ITERS = 300;
const AGE_SLOPE_LR = 0.05;

/** The growth-slope fit: same pattern as the age slope, on standardized 7-day change. */
const GROWTH_SLOPE_ITERS = 300;
const GROWTH_SLOPE_LR = 0.05;

/** The chains-count slope fit: same pattern as the age slope, on standardized chain count. */
const NCHAINS_SLOPE_ITERS = 300;
const NCHAINS_SLOPE_LR = 0.05;

/** The model's version label: the dashboard names it. */
export const MODEL_VERSION = 'radar-8';

/** How many live-token protocols the live lane carries, by market cap. */
export const LIVE_ROWS = 144;

/** A farm step: the action, what it costs, and how long it takes. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** One row of board.json: the ranked board's row. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  implied_value_usd: number;
  model: {
    launch_odds: number;
    peer_ratio: number;
    growth_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

/** The dashboard's compact view of one row, with the farm plan written out in full. */
export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  launch_odds: number;
  peer_ratio: number;
  growth_multiplier: number;
  farm_steps: string[];
}

/** A live-token protocol: it already trades, so the board shows the market's own value. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

/** One held-out check: what was held out, how many rows it covered, and the result. */
export interface ValidationCheck {
  name: string;
  held_out: string;
  n_train: number;
  n_test: number;
  auc: number;
  top_decile_hit_rate: number | null;
  note: string;
}

/** Everything the dashboard renders, from the snapshot. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  pre_token_size: number;
  token_bearing_size: number;
  validation: ValidationCheck[];
  rows: RadarRow[];
  live: LiveRow[];
}

/** Why the snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;

/** A finite number, else `fallback`. */
function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/** A whole day count from `from` to `to`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/**
 * The house watchlist rule, applied to the board's early rows: a protocol is not a wrapped,
 * staked or bridged product of one that trades. Any category naming a bridge, a staking
 * product or a wrapper — Bridge, Canonical Bridge, Cross Chain Bridge, Liquid Staking,
 * Liquid Restaking, Restaked BTC, Restaking, Staking Pool, Stablecoin Wrapper, or an
 * exchange — is out, as is a name carrying a whole word wrapped, staked or staking, a name
 * that begins with an exchange's name, or a version marker. (The snapshot carries no parent
 * protocol, so that part of the rule cannot be checked from its ten fields.)
 */
const EXCLUDED_CATEGORIES = new Set(['CEX']);
const EXCLUDED_CATEGORY_WORD = /(bridge|stak|wrap)/i;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** Whether a protocol is one the board may rank: pre-token and passing the watchlist rule. */
export function isRankable(p: SnapshotProtocol): boolean {
  if (!isPreToken(p) || VERSIONED.test(p.name)) return false;
  if (p.category !== null && (EXCLUDED_CATEGORIES.has(p.category) || EXCLUDED_CATEGORY_WORD.test(p.category))) return false;
  if (WRAPPED_WORD.test(p.name)) return false;
  for (const e of EXCHANGES) if (p.name === e || p.name.startsWith(`${e} `)) return false;
  return true;
}

/** The snapshot's protocol by slug. */
function bySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  return new Map(protocols.map((p) => [p.slug, p]));
}

/** The median of a non-empty list of numbers (the list is sorted in place). */
function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Clamp a number into [low, high]. */
function clamp(n: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, n));
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/**
 * Launch odds are stored to six decimals, not four: the dialog recomputes a row's implied
 * value from the stored terms and calls it stale past 0.1%, and four decimals cannot carry
 * a small odds faithfully — rounding 0.0367 to four places alone is a 0.14% error. Six
 * places keep the recompute within 0.01% for every row on the board.
 */
const round6 = (n: number): number => Math.round(n * 1e6) / 1e6;

/** Which TVL band a protocol sits in: log10 of TVL, in whole-dollar bands. */
function tvlBand(p: SnapshotProtocol): string {
  const log = Math.log10(Math.max(1, p.tvl_usd));
  if (log < 7) return 'tvl<7';
  if (log < 8) return 'tvl7-8';
  if (log < 9) return 'tvl8-9';
  if (log < 10) return 'tvl9-10';
  if (log < 11) return 'tvl10-11';
  return 'tvl11+';
}

/** Which age band a protocol sits in: unknown, or under 30 days, under 90, under 180,
 * under a year, under two, under three, under five, older. The young bands are split
 * finer than radar-6's — most protocols cluster in their first year, and one wide
 * under-a-year band cannot tell a month-old protocol from an eleven-month one. */
function ageBand(age: number | null): string {
  if (age === null) return 'age?';
  if (age < 30) return 'age<30d';
  if (age < 90) return 'age30-90d';
  if (age < 180) return 'age90-180d';
  if (age < 365) return 'age180-365d';
  if (age < 730) return 'age1-2y';
  if (age < 1095) return 'age2-3y';
  if (age < 1825) return 'age3-5y';
  return 'age5y+';
}

/**
 * The fitted launch odds for every protocol, from the snapshot alone. The token rate of each
 * (TVL band x age band) cell is smoothed toward the field's overall token rate, then adjusted by
 * the category's own smoothed token rate, clamped so no category dominates the fit. Two further
 * adjustments, both fit from the same snapshot: the token rate of the protocol's TVL quartile
 * inside its own category (peer-relative size: a protocol big for its category scores above a
 * small one at the same absolute TVL), and a per-category age slope (a one-variable logistic
 * fit of token-bearing on log age, fit per category and shrunk toward the field's slope). A protocol's own band, category, relative size and age are the
 * only inputs: no name is ever consulted.
 */
export interface OddsFit {
  /** odds by slug */
  odds: Map<string, number>;
  /** the field's overall token rate */
  base_rate: number;
  /** the smoothed token rate of each cell */
  cell_rates: Record<string, number>;
  /** the smoothed token rate of each category */
  category_rates: Record<string, number>;
  /** the smoothed token rate of each TVL quartile inside a category (key `category|q0..q3`) */
  rel_rates: Record<string, number>;
  /** each category's protocols' log10 TVL, sorted, for the quartile lookup */
  cat_tvls: Record<string, number[]>;
  /** the age-slope fit: logistic slope on standardized log age, with its mean and spread */
  age_slope: { b: number; mu: number; sd: number };
  /** the age slope per category, each shrunk toward the field's slope (see fitAgeSlopesByCategory) */
  age_slopes: Record<string, number>;
  /** the growth-slope fit: logistic slope on standardized clamped 7-day change, with its mean and spread */
  growth_slope: { b: number; mu: number; sd: number };
  /** the smoothed token rate of each first chain */
  chain_rates: Record<string, number>;
  /** the smoothed token rate of each second chain (protocols with fewer than two chains have none) */
  chain2_rates: Record<string, number>;
  /** the smoothed token rate of each (first chain, TVL band) cell */
  chain_tvl_rates: Record<string, number>;
  /** the chains-count slope fit: logistic slope on standardized chain count, with its mean and spread */
  nchains_slope: { b: number; mu: number; sd: number };
}

/**
 * One protocol's odds from a fit's rates alone: the token rate of its TVL band and age band,
 * adjusted by its category's own rate, by its TVL quartile inside its category, and by the
 * age slope of its own category (falling back to the field's slope for a category the fit
 * never saw), by the growth slope, by the token rate of its first chain, by a slope on
 * how many chains it runs on, by the token rate of its second chain, and by the token rate
 * of its first chain at its own TVL band. This is the only way a protocol the fit never saw is scored — a per-slug lookup
 * would fall back to the same constant for every held-out row and the validation would be
 * vacuous. fitOdds builds its map with this function, so the board and the held-out checks
 * score by the same arithmetic. A category the fit never saw falls back to the field's rate
 * for the category and relative-size terms, so the board and the checks never invent a rate —
 * but the chain-rate, second-chain-rate, chain-by-TVL and chains-count terms still vary inside a held-out category, because
 * chains cut across categories and the count is a field of the protocol's own record.
 */
export function oddsFromFit(p: SnapshotProtocol, fit: OddsFit, asOf: string, model: ModelConstants = MODEL): number {
  const cell = `${tvlBand(p)}|${ageBand(ageDays(asOf, p.listed_at))}`;
  const cellRate = fit.cell_rates[cell] ?? fit.base_rate;
  const catRate = fit.category_rates[p.category ?? 'Other'] ?? fit.base_rate;
  const catMult = clamp(catRate / fit.base_rate, model.category_floor, model.category_cap);
  const relKey = relTvlBucket(p, fit.cat_tvls, model.rel_quartiles);
  const relRate = relKey === null ? fit.base_rate : (fit.rel_rates[relKey] ?? fit.base_rate);
  const relMult = clamp(relRate / fit.base_rate, model.category_floor, model.category_cap);
  const ageMult = ageMultiplier(p, fit, asOf, model);
  const growthMult = growthSlopeMultiplier(p, fit.growth_slope, model);
  const chainMult = chainRateMultiplier(p, fit, model);
  const nchainsMult = nchainsMultiplier(p, fit.nchains_slope, model);
  const chain2Mult = chain2RateMultiplier(p, fit, model);
  const chainTvlMult = chainTvlMultiplier(p, fit, model);
  return softCapOdds(cellRate * catMult * relMult * ageMult * growthMult * chainMult * nchainsMult * chain2Mult * chainTvlMult);
}

/**
 * The soft cap on fitted odds: identity up to 0.90, then a smooth rational approach to
 * 0.95 that never quite touches it. A hard clamp ties every strong row at exactly 0.95
 * (fourteen board rows piled on one value in iter-4), so the top of the board ranks on
 * TVL alone and the held-out checks cannot tell those rows apart. This keeps every
 * row's own order: strictly increasing, continuous at 0.90, and it spreads a raw range
 * of 0.95-2.0 across odds 0.9045-0.9344 instead of one point. The floor is untouched:
 * no measured row sits below 0.005 (board minimum 0.067).
 */
function softCapOdds(raw: number): number {
  if (raw >= 0.9) {
    const u = raw - 0.9;
    return 0.9 + 0.05 * (u / (u + 0.5));
  }
  return Math.max(raw, 0.005);
}

/** Insertion point after any equal entries: the quartile of a log10 TVL in a sorted list. */
function bisectRight(values: number[], x: number): number {
  let lo = 0;
  let hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (values[mid]! <= x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Which TVL quartile a protocol sits in among its own category's protocols, or null when the
 * fit never saw its category: `category|q0` .. `category|q3`. Quartiles are cut on the fit's
 * own log10 TVL list, so a held-out category cannot borrow a rate it never earned.
 */
function relTvlBucket(p: SnapshotProtocol, catTvls: Record<string, number[]>, quartiles: number): string | null {
  const list = catTvls[p.category ?? 'Other'];
  if (list === undefined || list.length === 0) return null;
  const q = bisectRight(list, Math.log10(Math.max(1, p.tvl_usd))) / list.length;
  return `${p.category ?? 'Other'}|q${Math.min(quartiles - 1, Math.floor(q * quartiles))}`;
}

/**
 * The age slope: a one-variable logistic fit of token-bearing on standardized log age, by
 * plain gradient descent with fixed steps, so the fit is deterministic. Protocols with no
 * listed date sit at the mean (z = 0) and pull neither way. Returns the slope and the
 * standardizing mean and spread of the fit's log ages.
 */
export function fitAgeSlope(protocols: SnapshotProtocol[], asOf: string): { b: number; mu: number; sd: number } {
  const points: { z0: number | null; label: number }[] = [];
  const logs: number[] = [];
  for (const p of protocols) {
    const age = ageDays(asOf, p.listed_at);
    const logAge = age === null ? null : Math.log10(Math.max(1, age));
    if (logAge !== null) logs.push(logAge);
    points.push({ z0: logAge, label: isPreToken(p) ? 0 : 1 });
  }
  const mu = logs.length > 0 ? logs.reduce((a, b) => a + b, 0) / logs.length : 0;
  const sd = logs.length > 0 ? Math.sqrt(logs.reduce((a, b) => a + (b - mu) * (b - mu), 0) / logs.length) || 1 : 1;
  let a0 = 0;
  let b = 0;
  for (let iter = 0; iter < AGE_SLOPE_ITERS; iter++) {
    let ga = 0;
    let gb = 0;
    for (const pt of points) {
      const z = pt.z0 === null ? 0 : (pt.z0 - mu) / sd;
      const lin = Math.max(-30, Math.min(30, a0 + b * z));
      const pr = 1 / (1 + Math.exp(-lin));
      ga += pr - pt.label;
      gb += (pr - pt.label) * z;
    }
    a0 -= (AGE_SLOPE_LR * ga) / points.length;
    b -= (AGE_SLOPE_LR * gb) / points.length;
  }
  return { b, mu, sd };
}

/** The age-slope adjustment for one protocol: exp(slope x standardized log age), clamped.
 * The slope is its own category's, shrunk toward the field's; a category the fit never
 * saw falls back to the field's slope. */
function ageMultiplier(p: SnapshotProtocol, fit: OddsFit, asOf: string, model: ModelConstants): number {
  const age = ageDays(asOf, p.listed_at);
  const z = age === null ? 0 : (Math.log10(Math.max(1, age)) - fit.age_slope.mu) / fit.age_slope.sd;
  const b = fit.age_slopes[p.category ?? 'Other'] ?? fit.age_slope.b;
  return clamp(Math.exp(b * z), model.category_floor, model.category_cap);
}

/** Shrinkage weight for the per-category age slopes: a category's own fit is pulled toward
 * the field's slope by this many protocols' worth of prior — the same order as the
 * smoothing prior (20) the cell and category rates already use. */
const AGE_SLOPE_SHRINK_K = 20;

/**
 * The age slope per category: the same one-variable logistic fit as the global age slope,
 * fit on each category's own protocols with the field's standardizing mean and spread,
 * then shrunk toward the global slope. Age predicts launch differently across categories —
 * a DEX that has run two years with no token reads differently from an RWA protocol of
 * the same age — and the shrinkage keeps small categories from chasing their own noise.
 * A category the fit never saw has no entry here and falls back to the global slope, so
 * the held-out category folds score exactly as they did before this change.
 */
export function fitAgeSlopesByCategory(
  protocols: SnapshotProtocol[],
  asOf: string,
  global: { b: number; mu: number; sd: number },
): Record<string, number> {
  const byCat = new Map<string, SnapshotProtocol[]>();
  for (const p of protocols) {
    const list = byCat.get(p.category ?? 'Other') ?? [];
    list.push(p);
    byCat.set(p.category ?? 'Other', list);
  }
  const out: Record<string, number> = {};
  for (const [cat, ps] of byCat) {
    const points: { z0: number | null; label: number }[] = [];
    for (const p of ps) {
      const age = ageDays(asOf, p.listed_at);
      const z0 = age === null ? null : (Math.log10(Math.max(1, age)) - global.mu) / global.sd;
      points.push({ z0, label: isPreToken(p) ? 0 : 1 });
    }
    let a0 = 0;
    let b = 0;
    for (let iter = 0; iter < AGE_SLOPE_ITERS; iter++) {
      let ga = 0;
      let gb = 0;
      for (const pt of points) {
        const z = pt.z0 === null ? 0 : pt.z0;
        const lin = Math.max(-30, Math.min(30, a0 + b * z));
        const pr = 1 / (1 + Math.exp(-lin));
        ga += pr - pt.label;
        gb += (pr - pt.label) * z;
      }
      a0 -= (AGE_SLOPE_LR * ga) / points.length;
      b -= (AGE_SLOPE_LR * gb) / points.length;
    }
    out[cat] = (ps.length * b + AGE_SLOPE_SHRINK_K * global.b) / (ps.length + AGE_SLOPE_SHRINK_K);
  }
  return out;
}

/**
 * The growth slope: a one-variable logistic fit of token-bearing on standardized 7-day
 * change, by plain gradient descent with fixed steps, so the fit is deterministic — the
 * same pattern as the age slope. Change is clamped to the model's growth band first, so
 * one explosive week cannot move the fit; protocols with no 7-day change sit at the mean
 * (z = 0) and pull neither way. Returns the slope and the standardizing mean and spread
 * of the fit's clamped changes.
 */
export function fitGrowthSlope(protocols: SnapshotProtocol[], model: ModelConstants = MODEL): { b: number; mu: number; sd: number } {
  const points: { z0: number | null; label: number }[] = [];
  const changes: number[] = [];
  for (const p of protocols) {
    const change = p.change_7d === null ? null : clamp(finite(p.change_7d, 0), model.growth_floor, model.growth_cap);
    if (change !== null) changes.push(change);
    points.push({ z0: change, label: isPreToken(p) ? 0 : 1 });
  }
  const mu = changes.length > 0 ? changes.reduce((a, b) => a + b, 0) / changes.length : 0;
  const sd = changes.length > 0 ? Math.sqrt(changes.reduce((a, b) => a + (b - mu) * (b - mu), 0) / changes.length) || 1 : 1;
  let a0 = 0;
  let b = 0;
  for (let iter = 0; iter < GROWTH_SLOPE_ITERS; iter++) {
    let ga = 0;
    let gb = 0;
    for (const pt of points) {
      const z = pt.z0 === null ? 0 : (pt.z0 - mu) / sd;
      const lin = Math.max(-30, Math.min(30, a0 + b * z));
      const pr = 1 / (1 + Math.exp(-lin));
      ga += pr - pt.label;
      gb += (pr - pt.label) * z;
    }
    a0 -= (GROWTH_SLOPE_LR * ga) / points.length;
    b -= (GROWTH_SLOPE_LR * gb) / points.length;
  }
  return { b, mu, sd };
}

/** The growth-slope adjustment for one protocol: exp(slope x standardized 7-day change), clamped. */
function growthSlopeMultiplier(p: SnapshotProtocol, slope: { b: number; mu: number; sd: number }, model: ModelConstants): number {
  const change = p.change_7d === null ? null : clamp(finite(p.change_7d, 0), model.growth_floor, model.growth_cap);
  const z = change === null ? 0 : (change - slope.mu) / slope.sd;
  return clamp(Math.exp(slope.b * z), model.category_floor, model.category_cap);
}

/**
 * The chains-count slope: a one-variable logistic fit of token-bearing on standardized
 * chain count, by plain gradient descent with fixed steps, so the fit is deterministic —
 * the same pattern as the age and growth slopes. A protocol live on many chains reads
 * differently from a single-chain one, and the count is a field of its own record, so
 * the term varies inside a held-out category fold. Returns the slope and the
 * standardizing mean and spread of the fit's chain counts.
 */
export function fitNChainsSlope(protocols: SnapshotProtocol[]): { b: number; mu: number; sd: number } {
  const points: { z0: number; label: number }[] = [];
  const counts: number[] = [];
  for (const p of protocols) {
    const n = p.chains.length;
    counts.push(n);
    points.push({ z0: n, label: isPreToken(p) ? 0 : 1 });
  }
  const mu = counts.length > 0 ? counts.reduce((a, b) => a + b, 0) / counts.length : 0;
  const sd = counts.length > 0 ? Math.sqrt(counts.reduce((a, b) => a + (b - mu) * (b - mu), 0) / counts.length) || 1 : 1;
  let a0 = 0;
  let b = 0;
  for (let iter = 0; iter < NCHAINS_SLOPE_ITERS; iter++) {
    let ga = 0;
    let gb = 0;
    for (const pt of points) {
      const z = (pt.z0 - mu) / sd;
      const lin = Math.max(-30, Math.min(30, a0 + b * z));
      const pr = 1 / (1 + Math.exp(-lin));
      ga += pr - pt.label;
      gb += (pr - pt.label) * z;
    }
    a0 -= (NCHAINS_SLOPE_LR * ga) / points.length;
    b -= (NCHAINS_SLOPE_LR * gb) / points.length;
  }
  return { b, mu, sd };
}

/** The first chain a protocol names, or 'Other' when it names none. */
function firstChain(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'Other';
}

/**
 * The chain-rate adjustment for one protocol: its first chain's smoothed token rate
 * against the field's, clamped to the model's chain-rate band. The band is a reciprocal
 * pair (÷1.33..×1.33): the term can move odds by a third either way, never more — a
 * chain whose rate is genuinely low (Bitcoin's protocols launch less often) still
 * demotes its rows, but one chain cannot sink or lift a row on its own.
 */
function chainRateMultiplier(p: SnapshotProtocol, fit: OddsFit, model: ModelConstants): number {
  const rate = fit.chain_rates[firstChain(p)] ?? fit.base_rate;
  return clamp(rate / fit.base_rate, model.chain_rate_floor, model.chain_rate_cap);
}

/**
 * The chains-count adjustment for one protocol: exp(slope x standardized chain count),
 * clamped to the model's chains-count band. The band is a reciprocal pair (÷1.25..×1.25):
 * the raw count runs to the hundreds, and without the cap a 45-chain protocol would
 * ride the slope to twice the odds on this term alone — the cap keeps the tail honest.
 */
function nchainsMultiplier(p: SnapshotProtocol, slope: { b: number; mu: number; sd: number }, model: ModelConstants): number {
  const z = (p.chains.length - slope.mu) / slope.sd;
  return clamp(Math.exp(slope.b * z), model.nchains_floor, model.nchains_cap);
}

/** The second chain a protocol names, or null when it names fewer than two. */
function secondChain(p: SnapshotProtocol): string | null {
  return p.chains.length >= 2 ? p.chains[1]! : null;
}

/**
 * The second-chain-rate adjustment for one protocol: its second chain's smoothed token rate
 * against the field's, clamped to the model's second-chain band. A protocol with no second
 * chain scores 1 here — the term says nothing about it. The band is narrower than the
 * first chain's (÷1.18..×1.18): the second chain is the protocol's secondary deployment,
 * so it is weaker evidence than the chain the protocol names first.
 */
function chain2RateMultiplier(p: SnapshotProtocol, fit: OddsFit, model: ModelConstants): number {
  const second = secondChain(p);
  if (second === null) return 1;
  const rate = fit.chain2_rates[second] ?? fit.base_rate;
  return clamp(rate / fit.base_rate, model.chain2_rate_floor, model.chain2_rate_cap);
}

/**
 * The chain-by-TVL adjustment for one protocol: the smoothed token rate of its first chain
 * at its own TVL band, against the field's, clamped to the model's chain-by-TVL band.
 * The band is narrow (÷1.11..×1.11): the cell is a fine cut with small counts, so the
 * term may nudge a row, never carry it.
 */
function chainTvlMultiplier(p: SnapshotProtocol, fit: OddsFit, model: ModelConstants): number {
  const key = `${firstChain(p)}|${tvlBand(p)}`;
  const rate = fit.chain_tvl_rates[key] ?? fit.base_rate;
  return clamp(rate / fit.base_rate, model.chain_tvl_floor, model.chain_tvl_cap);
}

export function fitOdds(protocols: SnapshotProtocol[], asOf: string, model: ModelConstants = MODEL): OddsFit {
  const tokenBearing = protocols.filter((p) => !isPreToken(p)).length;
  const baseRate = protocols.length > 0 ? tokenBearing / protocols.length : model.smoothing_prior;

  const cells = new Map<string, { k: number; n: number }>();
  const cats = new Map<string, { k: number; n: number }>();
  for (const p of protocols) {
    const cell = `${tvlBand(p)}|${ageBand(ageDays(asOf, p.listed_at))}`;
    const c = cells.get(cell) ?? { k: 0, n: 0 };
    c.n += 1;
    if (!isPreToken(p)) c.k += 1;
    cells.set(cell, c);
    const cat = p.category ?? 'Other';
    const g = cats.get(cat) ?? { k: 0, n: 0 };
    g.n += 1;
    if (!isPreToken(p)) g.k += 1;
    cats.set(cat, g);
  }
  const smooth = (k: number, n: number): number => (k + model.smoothing_alpha * baseRate) / (n + model.smoothing_alpha);
  const cellRates: Record<string, number> = {};
  for (const [key, c] of cells) cellRates[key] = round4(smooth(c.k, c.n));
  const categoryRates: Record<string, number> = {};
  for (const [key, g] of cats) categoryRates[key] = round4(smooth(g.k, g.n));

  const catTvls: Record<string, number[]> = {};
  for (const p of protocols) {
    const list = catTvls[p.category ?? 'Other'] ?? [];
    list.push(Math.log10(Math.max(1, p.tvl_usd)));
    catTvls[p.category ?? 'Other'] = list;
  }
  for (const list of Object.values(catTvls)) list.sort((a, b) => a - b);
  const rels = new Map<string, { k: number; n: number }>();
  for (const p of protocols) {
    const key = relTvlBucket(p, catTvls, model.rel_quartiles);
    if (key === null) continue;
    const r = rels.get(key) ?? { k: 0, n: 0 };
    r.n += 1;
    if (!isPreToken(p)) r.k += 1;
    rels.set(key, r);
  }
  const relRates: Record<string, number> = {};
  for (const [key, r] of rels) relRates[key] = round4(smooth(r.k, r.n));

  const ageSlope = fitAgeSlope(protocols, asOf);
  const chainRates: Record<string, number> = {};
  const chains = new Map<string, { k: number; n: number }>();
  for (const p of protocols) {
    const c = chains.get(firstChain(p)) ?? { k: 0, n: 0 };
    c.n += 1;
    if (!isPreToken(p)) c.k += 1;
    chains.set(firstChain(p), c);
  }
  for (const [key, c] of chains) chainRates[key] = round4(smooth(c.k, c.n));
  const chain2Rates: Record<string, number> = {};
  const chains2 = new Map<string, { k: number; n: number }>();
  for (const p of protocols) {
    const second = secondChain(p);
    if (second === null) continue;
    const c = chains2.get(second) ?? { k: 0, n: 0 };
    c.n += 1;
    if (!isPreToken(p)) c.k += 1;
    chains2.set(second, c);
  }
  for (const [key, c] of chains2) chain2Rates[key] = round4(smooth(c.k, c.n));
  const chainTvlRates: Record<string, number> = {};
  const chainTvls = new Map<string, { k: number; n: number }>();
  for (const p of protocols) {
    const key = `${firstChain(p)}|${tvlBand(p)}`;
    const c = chainTvls.get(key) ?? { k: 0, n: 0 };
    c.n += 1;
    if (!isPreToken(p)) c.k += 1;
    chainTvls.set(key, c);
  }
  for (const [key, c] of chainTvls) chainTvlRates[key] = round4(smooth(c.k, c.n));
  const fit: OddsFit = {
    odds: new Map(),
    base_rate: round4(baseRate),
    cell_rates: cellRates,
    category_rates: categoryRates,
    rel_rates: relRates,
    cat_tvls: catTvls,
    age_slope: ageSlope,
    age_slopes: fitAgeSlopesByCategory(protocols, asOf, ageSlope),
    growth_slope: fitGrowthSlope(protocols, model),
    chain_rates: chainRates,
    chain2_rates: chain2Rates,
    chain_tvl_rates: chainTvlRates,
    nchains_slope: fitNChainsSlope(protocols),
  };
  for (const p of protocols) fit.odds.set(p.slug, oddsFromFit(p, fit, asOf, model));
  return fit;
}

/**
 * The peer value ratio for each category: the median market-cap-per-TVL-dollar of the
 * token-bearing protocols in it. Ratios are winsorized first: each list is clipped to its own
 * 5th and 95th percentiles (and to a sane absolute band), so one outlier cannot move the
 * median. A category with too few launched peers falls back to the whole field's median.
 */
export function peerRatios(protocols: SnapshotProtocol[], model: ModelConstants = MODEL): { by_category: Record<string, number>; overall: number } {
  const ratiosByCat = new Map<string, number[]>();
  const all: number[] = [];
  for (const p of protocols) {
    if (isPreToken(p) || p.mcap_usd === null || p.tvl_usd <= 0) continue;
    const ratio = clamp(p.mcap_usd / p.tvl_usd, model.ratio_clip_low, model.ratio_clip_high);
    all.push(ratio);
    const cat = p.category ?? 'Other';
    const list = ratiosByCat.get(cat) ?? [];
    list.push(ratio);
    ratiosByCat.set(cat, list);
  }
  const winsorizedMedian = (values: number[]): number => {
    if (values.length === 0) return 1;
    const sorted = [...values].sort((a, b) => a - b);
    if (sorted.length >= 10) {
      const lo = sorted[Math.floor(0.05 * (sorted.length - 1))]!;
      const hi = sorted[Math.ceil(0.95 * (sorted.length - 1))]!;
      return median(sorted.map((v) => clamp(v, lo, hi)));
    }
    return median(sorted);
  };
  const overall = all.length > 0 ? round4(winsorizedMedian(all)) : 1;
  const byCategory: Record<string, number> = {};
  for (const [cat, list] of ratiosByCat) {
    byCategory[cat] = list.length >= model.min_peers_for_category ? round4(winsorizedMedian(list)) : overall;
  }
  return { by_category: byCategory, overall };
}

/** The growth multiplier: 1 + clamped 7-day change, weighted. */
function growthMultiplier(p: SnapshotProtocol, model: ModelConstants): number {
  const growthPct = clamp(finite(p.change_7d, 0), model.growth_floor, model.growth_cap);
  return 1 + (growthPct / 100) * model.growth_weight;
}

/** The implied value of one pre-token protocol under a fitted odds map and peer ratios. */
export function impliedValue(
  p: SnapshotProtocol,
  asOf: string,
  odds: Map<string, number>,
  ratios: { by_category: Record<string, number>; overall: number },
  model: ModelConstants = MODEL,
): { implied: number; launch_odds: number; peer_ratio: number; growth_mult: number; age: number | null } {
  const age = ageDays(asOf, p.listed_at);
  const launchOdds = odds.get(p.slug) ?? model.smoothing_prior;
  const peerRatio = ratios.by_category[p.category ?? 'Other'] ?? ratios.overall;
  const growthMult = growthMultiplier(p, model);
  const implied = Math.max(1, Math.round(launchOdds * p.tvl_usd * peerRatio * growthMult));
  return { implied: Math.min(implied, 100_000_000_000_000), launch_odds: round6(launchOdds), peer_ratio: peerRatio, growth_mult: round4(growthMult), age };
}

/** The protocols the board ranks, strongest first, with ranks 1..n. */
export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): BoardRow[] {
  const fit = fitOdds(snapshot.protocols, snapshot.as_of, model);
  const ratios = peerRatios(snapshot.protocols, model);
  const index = bySlug(snapshot.protocols);
  const chosen = new Map<string, SnapshotProtocol>();
  // The watchlist is the floor: every slug on it, rankable or not, is on the board.
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  // The early radar: every other rankable pre-token protocol, whatever its TVL.
  for (const p of snapshot.protocols) {
    if (!chosen.has(p.slug) && isRankable(p)) chosen.set(p.slug, p);
  }

  const scored = [...chosen.values()].map((p) => {
    const v = impliedValue(p, snapshot.as_of, fit.odds, ratios, model);
    return { p, ...v };
  });
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
  return scored.map((s, i) => ({
    rank: i + 1,
    slug: s.p.slug,
    name: s.p.name,
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    mcap_usd: s.p.mcap_usd,
    listed_at: s.p.listed_at,
    gecko_id: s.p.gecko_id,
    symbol: s.p.symbol,
    token_status: 'pre-token',
    age_days: s.age,
    implied_value_usd: s.implied,
    model: {
      launch_odds: s.launch_odds,
      peer_ratio: s.peer_ratio,
      growth_multiplier: s.growth_mult,
      age_days: s.age,
    },
    farm_steps: farmSteps(s.p, s.age, i + 1).map(stepText),
  }));
}

/** A step as one string: its action, then its cost and time, within the gate's 20..600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

/** The first chain a protocol names, or a neutral phrase. */
function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** What one transaction costs on a chain, as a short phrase. */
function gasFor(chain: string): string {
  const c = chain.toLowerCase();
  if (c.includes('ethereum')) return 'about $4 to $12 of gas';
  if (c.includes('solana')) return 'about $0.01 to $0.05 of gas';
  if (c.includes('base') || c.includes('arbitrum') || c.includes('optimism') || c.includes('blast') || c.includes('scroll') || c.includes('linea') || c.includes('zksync') || c.includes('mantle') || c.includes('mode')) return 'about $0.20 to $1 of gas';
  if (c.includes('bsc') || c.includes('bnb')) return 'about $0.30 to $1 of gas';
  if (c.includes('polygon')) return 'about $0.05 to $0.30 of gas';
  if (c.includes('avalanche')) return 'about $0.50 to $2 of gas';
  return 'about $1 of gas';
}

/** How much capital one farm position needs, from the protocol's own TVL. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 300;
  if (p.tvl_usd >= 1_000_000_000) return 200;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

/** How long to hold, from the protocol's age: younger protocols get a longer qualifying window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 45;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** The category's one action, in the words a farmer can follow. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral') || c.includes('uncollateralized')) return `Lend $${capital} of USDC into ${name}'s lending market on ${chain} and leave the deposit earning.`;
  if (c.includes('dex') || c.includes('amm')) return `Add $${capital} of liquidity to ${name}'s deepest pool on ${chain} in a range you can watch.`;
  if (c.includes('yield') || c.includes('leveraged farm')) return `Deposit $${capital} into ${name}'s highest-yield vault on ${chain} and let the rewards compound.`;
  if (c.includes('bridge')) return `Bridge $${capital} of USDC into ${chain} through ${name}, then put the bridged funds to work in its app.`;
  if (c.includes('perpetual') || c.includes('derivative')) return `Deposit $${capital} of USDC as collateral on ${name} and open one small hedged position.`;
  if (c.includes('staking') || c.includes('restak')) return `Restake $${capital} of the chain's liquid staking token through ${name} and hold the receipt token.`;
  if (c.includes('rwa')) return `Buy $${capital} of ${name}'s tokenized real-world asset on ${chain} and hold it through the next distribution.`;
  if (c.includes('prediction')) return `Fund $${capital} and take one small position on a ${name} market you have read first.`;
  if (c.includes('curator') || c.includes('allocator') || c.includes('vault')) return `Allocate $${capital} into a ${name} curated vault on ${chain} and hold the vault shares.`;
  if (c.includes('stable')) return `Mint or hold $${capital} of ${name}'s stable asset on ${chain} and use it in one supported pool.`;
  if (c.includes('insurance')) return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy active.`;
  if (c.includes('chain') || c.includes('l1') || c.includes('l2')) return `Bridge $${capital} to ${chain} through ${name}'s own bridge and use one native app there.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position active.`;
}

/** A compact dollar figure: $12,345, $1.2M, $3.4B. */
function fmtUsdShort(n: number): string {
  if (n >= 1_000_000_000) return `$${(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(1)}K`;
  return `$${Math.round(n)}`;
}

/** The weekly qualifying action, in the words of the protocol's own category. */
function weeklyActionFor(p: SnapshotProtocol): string {
  const c = (p.category ?? '').toLowerCase();
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral') || c.includes('uncollateralized')) return 'top up the deposit or repay a small borrow';
  if (c.includes('dex') || c.includes('amm')) return 'make one small swap or adjust the liquidity range';
  if (c.includes('yield') || c.includes('leveraged farm')) return 'claim the vault rewards and restake them';
  if (c.includes('bridge')) return 'bridge a small amount through the app';
  if (c.includes('perpetual') || c.includes('derivative')) return 'open or close one small hedged position';
  if (c.includes('staking') || c.includes('restak')) return 'restake the week’s rewards';
  if (c.includes('rwa')) return 'check the distribution and hold the position';
  if (c.includes('prediction')) return 'settle or place one small market position';
  if (c.includes('curator') || c.includes('allocator') || c.includes('vault')) return 'review the vault allocation';
  if (c.includes('stable')) return 'use the stable asset in one supported pool';
  if (c.includes('insurance')) return 'check the cover stays active';
  if (c.includes('chain') || c.includes('l1') || c.includes('l2')) return 'use one native app on the chain';
  return 'make one qualifying deposit, swap or vote';
}

/** The governance or community step, in the words of the protocol's own category. */
function secondActionFor(p: SnapshotProtocol, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('dex') || c.includes('amm')) return `Vote on one gauge or pool-incentive proposal for ${name} on ${chain} and record the transaction in your farm log.`;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral') || c.includes('uncollateralized')) return `Vote on one risk-parameter proposal for ${name} on ${chain} and record the transaction in your farm log.`;
  if (c.includes('perpetual') || c.includes('derivative')) return `Vote on one market-listing proposal for ${name} on ${chain} and record the transaction in your farm log.`;
  if (c.includes('staking') || c.includes('restak')) return `Vote on one operator or validator-set proposal for ${name} on ${chain} and record the transaction in your farm log.`;
  if (c.includes('rwa')) return `Vote on one asset-onboarding proposal for ${name} on ${chain} and record the transaction in your farm log.`;
  if (c.includes('prediction')) return `Vote on one market-resolution rule for ${name} on ${chain} and record the transaction in your farm log.`;
  if (c.includes('bridge')) return `Vote on one supported-route proposal for ${name} on ${chain} and record the transaction in your farm log.`;
  return `Complete one governance vote or community task on ${name} and record the transaction in your farm log.`;
}

/** The claim step, in the words of the protocol's own category. */
function pointsActionFor(p: SnapshotProtocol, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('dex') || c.includes('amm')) return `Before you withdraw, open ${name}'s own points page for liquidity providers on ${chain} and claim only from the link it publishes.`;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral') || c.includes('uncollateralized')) return `Before you withdraw, open ${name}'s own points page for suppliers on ${chain} and claim only from the link it publishes.`;
  if (c.includes('staking') || c.includes('restak')) return `Before you withdraw, open ${name}'s own rewards page for stakers on ${chain} and claim only from the link it publishes.`;
  if (c.includes('yield') || c.includes('leveraged farm') || c.includes('curator') || c.includes('allocator') || c.includes('vault')) return `Before you withdraw, open ${name}'s own rewards page for vault depositors on ${chain} and claim only from the link it publishes.`;
  return `Before you withdraw, open ${name}'s own points or rewards page on ${chain} and claim only from the link it publishes.`;
}

/**
 * A protocol's farm plan: 11 steps for the top 40 rows, 7 for ranks 41-200, 5 below that.
 * Every step is derived from the protocol's own record (category, chains, TVL, age), never from
 * a hand-written list of names. Each step carries its cost and its time, never a slogan.
 * Each step also names the protocol's own figures — its chain, its capital, its TVL, its age —
 * so no two rows share a plan unless their records agree on every figure the step uses.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null, rank: number): FarmStep[] {
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const gas = gasFor(chain);
  const hold = holdDaysFor(age);
  const action = actionFor(p, capital, chain);
  const nChains = p.chains.length;
  const otherChains = p.chains.slice(1, 3).join(' and ');
  const moreChains = nChains > 3 ? ` and ${nChains - 3} more` : '';
  const tvlFloor = fmtUsdShort(p.tvl_usd * 0.8);
  const changeNote = p.change_7d === null ? '' : ` TVL moved ${p.change_7d >= 0 ? '+' : ''}${p.change_7d.toFixed(1)}% over the last 7 days.`;
  const wallet: FarmStep = {
    text: nChains > 1
      ? `Use a fresh wallet holding only the $${capital} you plan to farm with ${p.name} on ${chain}, its first of ${nChains} chains, and keep its seed phrase offline.`
      : `Use a fresh wallet holding only the $${capital} you plan to farm with ${p.name} on ${chain}, and keep its seed phrase offline.`,
    cost: gas,
    time: '5 minutes',
  };
  const bridge: FarmStep = {
    text: nChains > 1
      ? `Move $${capital} of USDC onto ${chain} first — ${p.name} also runs on ${otherChains}${moreChains} — through a bridge you have used before, and check the funds arrive before you touch ${p.name}.`
      : `Move $${capital} of USDC onto ${chain} first, through a bridge you have used before, and check the funds arrive before you touch ${p.name}.`,
    cost: gas,
    time: '10 to 20 minutes',
  };
  const act: FarmStep = {
    text: action,
    cost: `$${capital} of capital and ${gas}`,
    time: '15 minutes to set up',
  };
  const second: FarmStep = {
    text: secondActionFor(p, chain),
    cost: gas,
    time: '10 minutes',
  };
  const weekly: FarmStep = {
    text: `Each week, ${weeklyActionFor(p)} on ${chain} to keep the ${p.name} position qualifying.`,
    cost: 'about $2 of gas a week',
    time: '10 minutes a week',
  };
  const holdStep: FarmStep = {
    text: `Hold the position for at least ${hold} days — ${p.name} is ${age === null ? 'undated in the snapshot' : `${age} days old`} and holds ${fmtUsdShort(p.tvl_usd)} in TVL, so the activity is counted in more than one snapshot.`,
    cost: `the $${capital} stays in the position`,
    time: `${hold} days`,
  };
  const monitor: FarmStep = {
    text: `Check ${p.name}'s TVL and your points balance once a week; if TVL falls below ${tvlFloor} — a fifth under today's ${fmtUsdShort(p.tvl_usd)} — re-read the plan before adding funds.${changeNote}`,
    cost: 'nothing but the check',
    time: '5 minutes a week',
  };
  const points: FarmStep = {
    text: pointsActionFor(p, chain),
    cost: 'no fee to check, and never pay to claim',
    time: '10 minutes',
  };
  const exit: FarmStep = {
    text: `Plan the exit before you enter: after ${hold} days, unwind the $${capital} in small steps, allow for any cooldown ${p.name} states, and keep enough ${chain} gas to finish.`,
    cost: gas,
    time: '15 minutes to unwind',
  };
  const risk: FarmStep = {
    text: `Approve only the $${capital} you deposit on ${chain}, never an unlimited allowance, and verify every link on ${p.name}'s own page before signing.`,
    cost: 'nothing',
    time: '2 minutes',
  };
  const log: FarmStep = {
    text: `Write the ${chain} wallet, the ${hold}-day dates and every ${p.name} transaction in a farm log so you can repeat the $${capital} position or unwind it.`,
    cost: 'nothing but the log',
    time: '5 minutes',
  };
  if (rank <= 40) return [wallet, bridge, act, second, weekly, holdStep, monitor, points, exit, risk, log];
  if (rank <= 200) return [wallet, bridge, act, weekly, holdStep, points, log];
  return [wallet, act, weekly, holdStep, log];
}

/** The live-token protocols, by market cap, for the dashboard's live lane. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0))
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
    }));
}

/** A board row's compact form for data.js, with the farm plan written out in full. */
export function radarRow(row: BoardRow): RadarRow {
  return {
    rank: row.rank,
    slug: row.slug,
    name: row.name,
    category: row.category,
    chains: row.chains,
    tvl_usd: row.tvl_usd,
    change_7d: row.change_7d,
    mcap_usd: row.mcap_usd,
    listed_at: row.listed_at,
    age_days: row.age_days,
    implied_value_usd: row.implied_value_usd,
    launch_odds: row.model.launch_odds,
    peer_ratio: row.model.peer_ratio,
    growth_multiplier: row.model.growth_multiplier,
    farm_steps: row.farm_steps,
  };
}

/**
 * The area under the ROC curve of `scores` against `labels` (true = token-bearing), by the
 * Mann-Whitney rank sum with average ranks for ties. Deterministic: ties break by slug.
 */
export function auc(scores: { slug: string; score: number; label: boolean }[]): number {
  const ordered = [...scores].sort((a, b) => a.score - b.score || (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  let rankSum = 0;
  let i = 0;
  const nPos = ordered.filter((s) => s.label).length;
  const nNeg = ordered.length - nPos;
  if (nPos === 0 || nNeg === 0) return 0.5;
  while (i < ordered.length) {
    let j = i;
    while (j + 1 < ordered.length && ordered[j + 1]!.score === ordered[i]!.score) j++;
    const avgRank = (i + 1 + j + 1) / 2;
    for (let k = i; k <= j; k++) if (ordered[k]!.label) rankSum += avgRank;
    i = j + 1;
  }
  return (rankSum - (nPos * (nPos + 1)) / 2) / (nPos * nNeg);
}

/**
 * The time-split check: fit the odds on the older half of the snapshot (by listed_at) and test
 * them on the newer half. A model that only memorized its training rows scores near 0.5 here.
 */
export function timeSplitCheck(snapshot: Snapshot, model: ModelConstants = MODEL): ValidationCheck {
  const dated = snapshot.protocols.filter((p) => p.listed_at !== null);
  const dates = [...dated].map((p) => p.listed_at!).sort();
  const cut = dates[Math.floor(dates.length / 2)]!;
  const train = dated.filter((p) => (p.listed_at ?? '') <= cut);
  const test = dated.filter((p) => (p.listed_at ?? '') > cut);
  const fit = fitOdds(train, snapshot.as_of, model);
  const scores = test.map((p) => ({ slug: p.slug, score: oddsFromFit(p, fit, snapshot.as_of, model), label: !isPreToken(p) }));
  const value = auc(scores);
  const topDecile = [...scores].sort((a, b) => b.score - a.score).slice(0, Math.max(1, Math.floor(scores.length / 10)));
  const hits = topDecile.filter((s) => s.label).length;
  return {
    name: 'time split',
    held_out: `listed after ${cut}`,
    n_train: train.length,
    n_test: test.length,
    auc: round4(value),
    top_decile_hit_rate: topDecile.length > 0 ? round4(hits / topDecile.length) : null,
    note: 'Odds fit on the older half, tested on the newer half. Above 0.5 means the fit predicts which protocols record a token.',
  };
}

/** A deterministic 32-bit FNV-1a hash, for fold assignment and for the noise control. */
function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/**
 * The category-fold check: five folds over categories (a category always lands in one fold),
 * fit the odds on four folds and test on the fifth, then average. A model that only learned
 * one category's quirks scores near 0.5 here.
 */
export function categoryFoldCheck(snapshot: Snapshot, model: ModelConstants = MODEL): ValidationCheck {
  const foldOf = (p: SnapshotProtocol): number => fnv1a(p.category ?? 'Other') % 5;
  const aucs: number[] = [];
  let nTrain = 0;
  let nTest = 0;
  let folds = 0;
  for (let fold = 0; fold < 5; fold++) {
    const train = snapshot.protocols.filter((p) => foldOf(p) !== fold);
    const test = snapshot.protocols.filter((p) => foldOf(p) === fold);
    if (test.length === 0) continue;
    const fit = fitOdds(train, snapshot.as_of, model);
    const scores = test.map((p) => ({ slug: p.slug, score: oddsFromFit(p, fit, snapshot.as_of, model), label: !isPreToken(p) }));
    aucs.push(auc(scores));
    nTrain += train.length;
    nTest += test.length;
    folds++;
  }
  const mean = aucs.length > 0 ? aucs.reduce((a, b) => a + b, 0) / aucs.length : 0.5;
  return {
    name: 'category folds',
    held_out: 'one category fold of five',
    n_train: folds > 0 ? Math.round(nTrain / folds) : 0,
    n_test: folds > 0 ? Math.round(nTest / folds) : 0,
    auc: round4(mean),
    top_decile_hit_rate: null,
    note: 'Mean AUC over five folds, each holding out a fifth of the categories. Above 0.5 means the fit travels across categories.',
  };
}

/**
 * The noise control: a deterministic hash of the slug, scored by the same time-split test.
 * It must fail (AUC near 0.5). If noise passed, the test itself would have no power and the
 * time-split result would mean nothing.
 */
export function noiseControlCheck(snapshot: Snapshot, model: ModelConstants = MODEL): ValidationCheck {
  const dated = snapshot.protocols.filter((p) => p.listed_at !== null);
  const dates = [...dated].map((p) => p.listed_at!).sort();
  const cut = dates[Math.floor(dates.length / 2)]!;
  const test = dated.filter((p) => (p.listed_at ?? '') > cut);
  const scores = test.map((p) => ({ slug: p.slug, score: (fnv1a(p.slug) % 10000) / 10000, label: !isPreToken(p) }));
  const value = auc(scores);
  return {
    name: 'noise control',
    held_out: `listed after ${cut}`,
    n_train: 0,
    n_test: test.length,
    auc: round4(value),
    top_decile_hit_rate: null,
    note: 'A hash of the slug, not a model: it must score near 0.5, or the time-split test has no power.',
  };
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const board = buildBoard(snapshot, model);
  const live = liveRows(snapshot);
  const early = board.filter((r) => !snapshot.watchlist.includes(r.slug)).length;
  const preToken = snapshot.protocols.filter((p) => isPreToken(p)).length;
  const validation = [timeSplitCheck(snapshot, model), categoryFoldCheck(snapshot, model), noiseControlCheck(snapshot, model)];
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    live_size: live.length,
    pre_token_size: preToken,
    token_bearing_size: snapshot.protocols.length - preToken,
    validation,
    rows: board.map(radarRow),
    live,
  };
  return { board, radar };
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** Why a board is not one the gate will take, or null: coverage, ranks, order, one shared implied value, and farm steps. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/** A compact data.js: the dashboard's whole dataset as one script, no fetch and no network. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
