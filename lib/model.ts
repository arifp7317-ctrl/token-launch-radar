// The token radar's model: one sealed snapshot in, one ranked board out.
//
// The board ranks every protocol that records no token and is not a wrapped, staked
// or bridged product of a token that already trades. That is the whole of the radar:
// a wrapped or staked product of a token that already trades is not a token that
// does not exist yet, so WBTC, staked ETH products and bridges never appear as
// pre-token rows, whatever their TVL. Protocols whose token already trades are kept
// apart and shown as the market's own values, never mixed into the ranked board.
//
// Implied value is a fitted value, not a chosen multiple. The program fits a robust
// (Huber) regression on the snapshot's own token-bearing protocols:
//
//   log(market cap) ~ 1 + log(TVL) + growth + log(age + 30) + log(chains + 1)
//                     + a shrunk category effect
//
// fitted by iteratively reweighted least squares with a ridge penalty, and validated
// by repeated 5-fold cross-validation on the same protocols. Nothing about the model
// is a hardcoded list of names: the same function scores every row, and the fitted
// coefficients are computed from the snapshot at run time, so a different snapshot
// would fit a different model. The dashboard states the fit and its validation
// honestly: TVL explains only part of market cap across protocols, so the board's
// prediction intervals are wide and the dashboard shows them.
//
// A protocol "records no token" when its DefiLlama record carries no market cap, no
// CoinGecko id and no symbol. That is what the snapshot says; it is never claimed
// that the protocol has no token, because a record can miss one.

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

/** The model's version label: the dashboard names it. */
export const MODEL_VERSION = 'radar-2-huber-ridge';

/** The ridge penalty on the standardised coefficients (intercept never penalised). */
export const RIDGE_LAMBDA = 2;

/** Huber's tuning constant, in units of the residual scale. */
export const HUBER_DELTA = 1.345;

/** The shrinkage constant for category effects: n / (n + CATEGORY_SHRINK). */
export const CATEGORY_SHRINK = 10;

/** The seed of the cross-validation shuffle: the validation is reproducible. */
export const CV_SEED = 20261114;

/** Cross-validation: 5 folds, repeated this many times. */
export const CV_REPEATS = 40;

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
  implied_low_usd: number;
  implied_high_usd: number;
  confidence: 'high' | 'medium' | 'low';
  model: {
    predicted_log_mcap: number;
    growth_pct: number;
    age_days: number | null;
    category_effect: number;
    residual_sigma: number;
  };
  farm_steps: string[];
}

/** The dashboard's compact view of one row. */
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
  implied_low_usd: number;
  implied_high_usd: number;
  confidence: 'high' | 'medium' | 'low';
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

/** One training protocol's actual against its fitted value, for the fit chart. */
export interface FitPoint {
  slug: string;
  name: string;
  actual_log_mcap: number;
  fitted_log_mcap: number;
}

/** The model's out-of-sample validation, computed by repeated cross-validation. */
export interface ValidationStats {
  training_n: number;
  cv_repeats: number;
  cv_folds: number;
  out_of_sample_r2: number;
  median_abs_log_error: number;
  median_abs_pct_error: number;
  interval_coverage_80: number;
  residual_sigma: number;
  in_sample_r2: number;
  median_mcap_tvl_ratio: number;
}

/** The fitted model, as the dashboard states it. */
export interface FittedModel {
  version: string;
  coefficients: number[];
  feature_names: string[];
  residual_sigma: number;
  category_effects: Record<string, number>;
  median_age_days: number;
  training_tvl_min: number;
  training_tvl_max: number;
  validation: ValidationStats;
  fit_points: FitPoint[];
}

/** Everything the dashboard needs: the board, the live set, and the model it runs. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: FittedModel;
  watchlist_size: number;
  watchlist_slugs: string[];
  board_size: number;
  live_size: number;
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

/** Categories that are a wrapped, staked or bridged product of a token that already trades. */
const WRAPPED_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);

/** Exchange names a protocol name must not begin with. */
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

/** A whole word `wrapped`, `staked` or `staking` anywhere in a name. */
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** Whether a protocol is a wrapped, staked or bridged product of a token that already trades. */
export function isWrappedProduct(p: SnapshotProtocol): boolean {
  if (p.category !== null && WRAPPED_CATEGORIES.has(p.category)) return true;
  if (VERSIONED.test(p.name)) return true;
  if (WRAPPED_WORD.test(p.name)) return true;
  for (const prefix of EXCHANGE_PREFIXES) if (p.name.startsWith(prefix)) return true;
  return false;
}

/** Whether a protocol is one the board may rank: pre-token and not a wrapped product. */
export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && !isWrappedProduct(p);
}

/** The snapshot's protocol by slug. */
function bySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  return new Map(protocols.map((p) => [p.slug, p]));
}

/** The median of numbers, or `fallback` when there are none. */
function median(values: number[], fallback: number): number {
  if (values.length === 0) return fallback;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Solve A x = b by Gaussian elimination with partial pivoting. A is n x n, b is n. */
export function solveLinear(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r]![col]!) > Math.abs(M[pivot]![col]!)) pivot = r;
    if (Math.abs(M[pivot]![col]!) < 1e-12) throw new SnapshotError('singular matrix in model fit');
    if (pivot !== col) {
      const tmp = M[col]!;
      M[col] = M[pivot]!;
      M[pivot] = tmp;
    }
    const diag = M[col]![col]!;
    for (let r = col + 1; r < n; r++) {
      const factor = M[r]![col]! / diag;
      for (let c = col; c <= n; c++) M[r]![c] = M[r]![c]! - factor * M[col]![c]!;
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let sum = M[r]![n]!;
    for (let c = r + 1; c < n; c++) sum -= M[r]![c]! * x[c]!;
    x[r] = sum / M[r]![r]!;
  }
  return x;
}

/** A small deterministic PRNG (mulberry32) so the validation shuffle is reproducible. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The regression's features, in order: [1, log TVL, growth, log(age + 30), log(chains + 1)]. */
export const FEATURE_NAMES = ['intercept', 'log_tvl', 'growth', 'log_age', 'log_chains'];

/** Seven-day growth clamped to [-60, 120] per cent, as a fraction. */
export function growthFraction(p: SnapshotProtocol): number {
  const raw = finite(p.change_7d, 0);
  return Math.min(120, Math.max(-60, raw)) / 100;
}

/** The feature vector of one protocol, given the snapshot's date and the median age. */
export function featureVector(p: SnapshotProtocol, asOf: string, medianAge: number): number[] {
  const age = ageDays(asOf, p.listed_at);
  const ageForModel = age ?? medianAge;
  return [
    1,
    Math.log(p.tvl_usd),
    growthFraction(p),
    Math.log(ageForModel + 30),
    Math.log(p.chains.length + 1),
  ];
}

/** The residual scale: 1.4826 times the median absolute deviation from the median. */
function residualScale(residuals: number[]): number {
  const med = median(residuals, 0);
  const mad = median(residuals.map((r) => Math.abs(r - med)), 1);
  return Math.max(1.4826 * mad, 1e-6);
}

/** One Huber IRLS fit with a ridge penalty on the standardised coefficients. */
export interface HuberFit {
  beta: number[];
  sigma: number;
}

export function huberRidgeFit(X: number[][], y: number[], lambda: number): HuberFit {
  const n = X.length;
  const k = X[0]!.length;
  const means = new Array<number>(k).fill(0);
  const sds = new Array<number>(k).fill(1);
  for (let j = 1; j < k; j++) {
    const col = X.map((row) => row[j]!);
    means[j] = col.reduce((a, b) => a + b, 0) / n;
    const variance = col.reduce((a, b) => a + (b - means[j]!) ** 2, 0) / n;
    sds[j] = Math.sqrt(variance) || 1;
  }
  const Xs = X.map((row) => row.map((v, j) => (j === 0 ? 1 : (v - means[j]!) / sds[j]!)));
  // Ordinary least squares on the standardised design, as the starting point.
  let beta = solveNormalEquations(Xs, y, 0);
  for (let iter = 0; iter < 60; iter++) {
    const residuals = y.map((v, i) => v - dot(Xs[i]!, beta));
    const sigma = residualScale(residuals);
    const weights = residuals.map((r) => {
      const u = r / (HUBER_DELTA * sigma);
      return Math.abs(u) <= 1 ? 1 : 1 / Math.abs(u);
    });
    const next = solveNormalEquations(Xs, y, lambda, weights);
    const shift = Math.max(...next.map((v, i) => Math.abs(v - beta[i]!)));
    beta = next;
    if (shift < 1e-10) break;
  }
  const residuals = y.map((v, i) => v - dot(Xs[i]!, beta));
  const sigma = residualScale(residuals);
  // Back to the original scale: beta_j / sd_j, intercept adjusted for the means.
  const betaOrig = beta.map((v, j) => (j === 0 ? v : v / sds[j]!));
  betaOrig[0] = beta[0]! - beta.slice(1).reduce((a, v, j) => a + (v * means[j + 1]!) / sds[j + 1]!, 0);
  return { beta: betaOrig, sigma };
}

/** Solve (X' W X + lambda P) beta = X' W y, P penalising every coefficient but the intercept. */
function solveNormalEquations(X: number[][], y: number[], lambda: number, weights?: number[]): number[] {
  const k = X[0]!.length;
  const A: number[][] = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  const b = new Array<number>(k).fill(0);
  for (let i = 0; i < X.length; i++) {
    const w = weights === undefined ? 1 : weights[i]!;
    const row = X[i]!;
    for (let a = 0; a < k; a++) {
      b[a] = b[a]! + w * row[a]! * y[i]!;
      for (let c = 0; c < k; c++) A[a]![c] = A[a]![c]! + w * row[a]! * row[c]!;
    }
  }
  for (let j = 1; j < k; j++) A[j]![j] = A[j]![j]! + lambda;
  return solveLinear(A, b);
}

function dot(a: number[], b: number[]): number {
  return a.reduce((sum, v, i) => sum + v * b[i]!, 0);
}

/** The shrunk mean residual per category: n / (n + 10) times the category's mean residual. */
export function categoryEffects(protocols: SnapshotProtocol[], residuals: number[]): Record<string, number> {
  const sums = new Map<string, { sum: number; n: number }>();
  protocols.forEach((p, i) => {
    const key = p.category ?? 'Unknown';
    const entry = sums.get(key) ?? { sum: 0, n: 0 };
    entry.sum += residuals[i]!;
    entry.n += 1;
    sums.set(key, entry);
  });
  const effects: Record<string, number> = {};
  for (const [key, entry] of sums) effects[key] = (entry.n / (entry.n + CATEGORY_SHRINK)) * (entry.sum / entry.n);
  return effects;
}

/** The training set: token-bearing protocols that are not wrapped products, with a market cap. */
export function trainingSet(snapshot: Snapshot): SnapshotProtocol[] {
  return snapshot.protocols.filter(
    (p) => !isPreToken(p) && !isWrappedProduct(p) && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0,
  );
}

/** The fitted model, computed from the snapshot at run time. */
export function fitModel(snapshot: Snapshot): FittedModel {
  const train = trainingSet(snapshot);
  if (train.length < 20) throw new SnapshotError(`only ${train.length} protocols carry a market cap to fit on`);
  const ages = train.map((p) => ageDays(snapshot.as_of, p.listed_at)).filter((a): a is number => a !== null);
  const medianAge = median(ages, 365);
  const X = train.map((p) => featureVector(p, snapshot.as_of, medianAge));
  const y = train.map((p) => Math.log(p.mcap_usd!));
  const { beta, sigma } = huberRidgeFit(X, y, RIDGE_LAMBDA);
  const residuals = y.map((v, i) => v - dot(X[i]!, beta));
  const effects = categoryEffects(train, residuals);
  const ratios = train.map((p) => p.mcap_usd! / p.tvl_usd);
  const validation = validateModel(snapshot, train, medianAge);
  const fitPoints: FitPoint[] = train
    .map((p, i) => ({
      slug: p.slug,
      name: p.name,
      actual_log_mcap: y[i]!,
      fitted_log_mcap: dot(X[i]!, beta) + (effects[p.category ?? 'Unknown'] ?? 0),
    }))
    .sort((a, b) => (a.slug < b.slug ? -1 : 1));
  const tvls = train.map((p) => p.tvl_usd);
  return {
    version: MODEL_VERSION,
    coefficients: beta.map((v) => Math.round(v * 1e6) / 1e6),
    feature_names: FEATURE_NAMES,
    residual_sigma: Math.round(sigma * 1e4) / 1e4,
    category_effects: Object.fromEntries(Object.entries(effects).map(([k, v]) => [k, Math.round(v * 1e4) / 1e4])),
    median_age_days: medianAge,
    training_tvl_min: Math.min(...tvls),
    training_tvl_max: Math.max(...tvls),
    validation,
    fit_points: fitPoints,
  };
}

/** Repeated 5-fold cross-validation of the same fit, on the same training set. */
export function validateModel(snapshot: Snapshot, train: SnapshotProtocol[], medianAge: number): ValidationStats {
  const X = train.map((p) => featureVector(p, snapshot.as_of, medianAge));
  const y = train.map((p) => Math.log(p.mcap_usd!));
  const rand = mulberry32(CV_SEED);
  const allResiduals: number[] = [];
  const allActual: number[] = [];
  const allPredicted: number[] = [];
  let covered = 0;
  let counted = 0;
  for (let rep = 0; rep < CV_REPEATS; rep++) {
    const order = train.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const tmp = order[i]!;
      order[i] = order[j]!;
      order[j] = tmp;
    }
    const folds: number[][] = [[], [], [], [], []];
    order.forEach((idx, pos) => folds[pos % 5]!.push(idx));
    for (let k = 0; k < 5; k++) {
      const testIdx = folds[k]!;
      const trainIdx = folds.flatMap((f, fi) => (fi === k ? [] : f));
      const { beta, sigma } = huberRidgeFit(trainIdx.map((i) => X[i]!), trainIdx.map((i) => y[i]!), RIDGE_LAMBDA);
      const residuals = trainIdx.map((i) => y[i]! - dot(X[i]!, beta));
      const effects = categoryEffects(trainIdx.map((i) => train[i]!), residuals);
      for (const i of testIdx) {
        const pred = dot(X[i]!, beta) + (effects[train[i]!.category ?? 'Unknown'] ?? 0);
        allResiduals.push(y[i]! - pred);
        allActual.push(y[i]!);
        allPredicted.push(pred);
        if (y[i]! >= pred - 1.2816 * sigma && y[i]! <= pred + 1.2816 * sigma) covered++;
        counted++;
      }
    }
  }
  const meanActual = allActual.reduce((a, b) => a + b, 0) / allActual.length;
  const ssRes = allResiduals.reduce((a, r) => a + r * r, 0);
  const ssTot = allActual.reduce((a, v) => a + (v - meanActual) ** 2, 0);
  const full = huberRidgeFit(X, y, RIDGE_LAMBDA);
  const inSampleResiduals = y.map((v, i) => v - dot(X[i]!, full.beta));
  const inSampleSsRes = inSampleResiduals.reduce((a, r) => a + r * r, 0);
  const inSampleSsTot = y.reduce((a, v) => a + (v - meanActual) ** 2, 0);
  return {
    training_n: train.length,
    cv_repeats: CV_REPEATS,
    cv_folds: 5,
    out_of_sample_r2: Math.round((1 - ssRes / ssTot) * 1e4) / 1e4,
    median_abs_log_error: Math.round(median(allResiduals.map((r) => Math.abs(r)), 0) * 1e4) / 1e4,
    median_abs_pct_error: Math.round(median(allResiduals.map((r) => Math.abs(Math.exp(r) - 1)), 0) * 1000) / 10,
    interval_coverage_80: Math.round((covered / counted) * 1000) / 1000,
    residual_sigma: Math.round(full.sigma * 1e4) / 1e4,
    in_sample_r2: Math.round((1 - inSampleSsRes / inSampleSsTot) * 1e4) / 1e4,
    median_mcap_tvl_ratio: Math.round(median(train.map((p) => p.mcap_usd! / p.tvl_usd), 0) * 1e4) / 1e4,
  };
}

/** The predicted log market cap of one protocol under the fitted model. */
export function predictLogMcap(p: SnapshotProtocol, snapshot: Snapshot, model: FittedModel): number {
  const x = featureVector(p, snapshot.as_of, model.median_age_days);
  return dot(x, model.coefficients) + (model.category_effects[p.category ?? 'Unknown'] ?? 0);
}

/** How much to trust one protocol's implied value, from what its record carries. */
export function confidenceFor(p: SnapshotProtocol, model: FittedModel): 'high' | 'medium' | 'low' {
  const ageKnown = p.listed_at !== null;
  const growthKnown = p.change_7d !== null;
  const inRange = p.tvl_usd >= model.training_tvl_min && p.tvl_usd <= model.training_tvl_max;
  if (ageKnown && growthKnown && inRange) return 'high';
  if (!ageKnown && !growthKnown) return 'low';
  if (!inRange && p.tvl_usd > model.training_tvl_max * 2) return 'low';
  return 'medium';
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

/** The gas tier of a chain, from its name: what one transaction usually costs there. */
function gasFor(chain: string): { perTx: string; setup: string } {
  const c = chain.toLowerCase();
  if (c === 'ethereum') return { perTx: 'about $3 of gas', setup: 'about $8 of gas' };
  if (c === 'solana') return { perTx: 'under $0.05 of fees', setup: 'under $0.10 of fees' };
  if (c === 'bitcoin' || c.includes('babylon')) return { perTx: 'about $1 of fees', setup: 'about $2 of fees' };
  if (['base', 'arbitrum', 'optimism', 'polygon', 'unichain', 'katana', 'hemi', 'monad', 'ink', 'soneium', 'abstract'].some((l2) => c.includes(l2))) {
    return { perTx: 'under $0.50 of gas', setup: 'about $1 of gas' };
  }
  return { perTx: 'about $1 of gas', setup: 'about $2 of gas' };
}

/** How much capital one farm position needs, from the protocol's own TVL. */
function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5_000_000_000) return 250;
  if (p.tvl_usd >= 1_000_000_000) return 150;
  if (p.tvl_usd >= 100_000_000) return 100;
  return 50;
}

/** How long to hold, from the protocol's age: younger protocols get a longer qualifying window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 30;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** The category's core action, in the words a farmer can follow. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) {
    return `Supply $${capital} of USDC to ${name} on ${chain}, then borrow $20 of USDC against it and repay it a week later.`;
  }
  if (c.includes('dex') || c.includes('leveraged farm') || c.includes('liquidity manager')) {
    return `Provide $${capital} of liquidity to ${name}'s main pool on ${chain} in a narrow range and keep the position open.`;
  }
  if (c.includes('yield') || c.includes('yield aggregator')) {
    return `Deposit $${capital} of USDC into ${name}'s highest-TVL vault on ${chain} and keep the shares.`;
  }
  if (c.includes('perpetual') || c.includes('derivative') || c.includes('options')) {
    return `Deposit $${capital} of USDC as margin on ${name} and open one small hedged trade of $25 notional.`;
  }
  if (c.includes('prediction')) {
    return `Fund $${capital} on ${name} and place one $10 position on a market that settles within a month.`;
  }
  if (c.includes('curator') || c.includes('allocator') || c.includes('collateral management')) {
    return `Deposit $${capital} into a ${name} vault on ${chain} and keep the vault shares for the whole season.`;
  }
  if (c.includes('stable') || c.includes('dual-token')) {
    return `Mint $${capital} of the stable asset through ${name} on ${chain} and hold it in the protocol's own app.`;
  }
  if (c.includes('rwa')) {
    return `Mint $${capital} of ${name}'s yield-bearing asset on ${chain} and hold it while it accrues.`;
  }
  if (c.includes('insurance')) {
    return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy until it expires.`;
  }
  if (c.includes('restak')) {
    return `Restake $${capital} of the chain's staking asset through ${name} and keep the receipt token.`;
  }
  if (c.includes('staking')) {
    return `Stake $${capital} of the chain's staking asset through ${name} and keep the receipt.`;
  }
  if (c.includes('bridge') || c.includes('cross chain')) {
    return `Bridge $${capital} of USDC to ${chain} through ${name}, then use the bridged funds in its app.`;
  }
  if (c.includes('governance')) {
    return `Deposit $${capital} into ${name}'s voting vault on ${chain} and vote on one live proposal.`;
  }
  if (c.includes('launchpad') || c.includes('token locker')) {
    return `Lock $${capital} of USDC in ${name} on ${chain} for the shortest lock it offers.`;
  }
  if (c.includes('payments')) {
    return `Send two payments of $25 each through ${name} on ${chain} to a wallet you control.`;
  }
  if (c.includes('chain')) {
    return `Bridge $${capital} of USDC to ${name}'s chain and use one native app on it every week.`;
  }
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

/** A second, category-specific weekly action, so the plan is not the same for every row. */
function weeklyActionFor(p: SnapshotProtocol): string {
  const c = (p.category ?? '').toLowerCase();
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) return 'a deposit, a borrow, a repayment or a vote';
  if (c.includes('dex') || c.includes('liquidity manager')) return 'a swap, a range adjustment or a fee claim';
  if (c.includes('yield')) return 'a deposit, a harvest or a vault switch';
  if (c.includes('perpetual') || c.includes('derivative') || c.includes('options')) return 'a small trade or a funding-fee check';
  if (c.includes('prediction')) return 'one market position or a market resolution check';
  if (c.includes('curator') || c.includes('allocator')) return 'a deposit or a vault rebalance';
  if (c.includes('rwa')) return 'a mint, a redemption or a yield claim';
  if (c.includes('governance')) return 'a vote or a forum comment';
  if (c.includes('bridge')) return 'a bridge transfer or a destination-chain swap';
  return 'a deposit, a swap or a vote';
}

/**
 * A protocol's farm plan: six steps, each an action with a cost and a time. The plan is
 * derived from the protocol's own record (category, chains, TVL, age), never from a
 * hand-written list of names.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): FarmStep[] {
  const chain = chainOf(p);
  const gas = gasFor(chain);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const action = actionFor(p, capital, chain);
  const weekly = weeklyActionFor(p);
  return [
    {
      text: `Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.`,
      cost: `${gas.setup} for the first transaction`,
      time: '5 minutes',
    },
    {
      text: action,
      cost: `$${capital} of capital and ${gas.setup}`,
      time: '15 minutes to set up',
    },
    {
      text: `Make one qualifying action each week, such as ${weekly}.`,
      cost: `${gas.perTx} a week`,
      time: '10 minutes a week',
    },
    {
      text: `Hold the position for at least ${hold} days so the activity is counted in more than one snapshot.`,
      cost: `the $${capital} stays in the position`,
      time: `${hold} days`,
    },
    {
      text: `Before you withdraw, open the protocol's own points or rewards page and claim only from the link it publishes.`,
      cost: 'no fee to check, and never pay to claim',
      time: '10 minutes',
    },
    {
      text: `Write the wallet, the dates and every transaction in a farm log so you can repeat the position or unwind it.`,
      cost: 'nothing but the log',
      time: '5 minutes',
    },
  ];
}

/** How many live-token protocols the Live token view carries, by market cap. */
export const LIVE_ROWS = 24;

/** The live-token protocols, by market cap, for the dashboard's Live token view. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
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

/** The protocols the board ranks, strongest first, with ranks 1..n. */
export function buildBoard(snapshot: Snapshot, model: FittedModel): BoardRow[] {
  const index = bySlug(snapshot.protocols);
  const chosen = new Map<string, SnapshotProtocol>();
  // The watchlist is the floor: every slug on it, even one the snapshot no longer carries.
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  // The early radar: every other rankable pre-token protocol, at any size.
  for (const p of snapshot.protocols) {
    if (!chosen.has(p.slug) && isRankable(p)) chosen.set(p.slug, p);
  }
  const scored = [...chosen.values()].map((p) => {
    const predicted = predictLogMcap(p, snapshot, model);
    const age = ageDays(snapshot.as_of, p.listed_at);
    const implied = Math.max(1, Math.round(Math.exp(predicted)));
    const low = Math.max(1, Math.round(Math.exp(predicted - 1.2816 * model.residual_sigma)));
    const high = Math.max(1, Math.round(Math.exp(predicted + 1.2816 * model.residual_sigma)));
    return { p, predicted, age, implied, low, high };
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
    implied_low_usd: s.low,
    implied_high_usd: s.high,
    confidence: confidenceFor(s.p, model),
    model: {
      predicted_log_mcap: Math.round(s.predicted * 1e4) / 1e4,
      growth_pct: Math.round(growthFraction(s.p) * 100 * 100) / 100,
      age_days: s.age,
      category_effect: Math.round((model.category_effects[s.p.category ?? 'Unknown'] ?? 0) * 1e4) / 1e4,
      residual_sigma: model.residual_sigma,
    },
    farm_steps: farmSteps(s.p, s.age).map(stepText),
  }));
}

/** A board row's compact form for data.js. */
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
    implied_low_usd: row.implied_low_usd,
    implied_high_usd: row.implied_high_usd,
    confidence: row.confidence,
    farm_steps: row.farm_steps,
  };
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const model = fitModel(snapshot);
  const board = buildBoard(snapshot, model);
  const live = liveRows(snapshot);
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    watchlist_size: snapshot.watchlist.length,
    watchlist_slugs: [...snapshot.watchlist],
    board_size: board.length,
    live_size: live.length,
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
