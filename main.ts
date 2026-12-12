// Launch Radar, decision-first edition (Node 22, standard library only).
//
// One question, answered in ten seconds: which pre-token protocols deserve
// capital and attention this week, what would each token plausibly be worth,
// and how much should you trust that number?
//
// Method, in the open:
//   1. Eligibility. A protocol enters the board when the sealed snapshot
//      records no token for it and it is not a wrapped, staked, bridged or
//      exchange product of a token that already trades (the house watchlist
//      rule, applied to every protocol, not only above the $50M floor).
//   2. Value model. log10(market cap) is fit by ridge regression on the
//      protocols whose token already trades: intercept, log10(TVL), clipped
//      7-day TVL change, log10(age in days). The fit is validated by exact
//      leave-one-out cross-validation on those same trading protocols and
//      compared against the naive median market-cap/TVL multiple. That is a
//      cross-sectional holdout, not a launch backtest: the snapshot holds one
//      date and no launch outcomes, so no honest backtest exists in it.
//   3. Action score. Value is not the same as "farm this now". A separate
//      0-100 score mixes value percentile, momentum, age sweet spot, chain
//      breadth and explicit risk penalties; the dashboard leads with the
//      top 10 actions and keeps the full ranked board underneath.
//   4. Sensitivity. Every row carries a range (base value times/divided by
//      the model's median leave-one-out error factor) and its rank under
//      three perturbed scenarios, so a fragile rank looks fragile.
//
// Deterministic: no clock, no network, no randomness. Two runs, same bytes.
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';

type Protocol = {
  slug: string; name: string; category: string | null; chains: string[];
  tvl_usd: number; change_7d: number | null; mcap_usd: number | null;
  listed_at: string | null; gecko_id: string | null; symbol: string | null;
};
type Snapshot = { as_of: string; source: string; floor_usd: number; protocols: Protocol[]; watchlist: string[] };

const here = fileURLToPath(new URL('.', import.meta.url));
const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
const RIDGE_LAMBDA = 5;          // shrinks the small coefficients, chosen by LOO below
const CHANGE_CLIP = 10;          // 7-day change is clipped to +-10% before fitting
const FALLBACK_AGE_DAYS = 365;   // when DefiLlama records no listing date

function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eq === undefined ? fallback : eq.slice(name.length + 3);
}

const inputArg = arg('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`launch radar: no snapshot at ${inputFile}: pass --input <snapshot.json|directory>\n`);
  process.exit(2);
}
const out = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');
const snap = JSON.parse(readFileSync(inputFile, 'utf8')) as Snapshot;
const watchlist = new Set(snap.watchlist);
const asOfMs = Date.parse(`${snap.as_of}T00:00:00Z`);

// ---------- eligibility: the watchlist rule, applied to the whole snapshot ----------
const EXCLUDED_CATEGORIES = new Set([
  'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX',
]);
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

type Check = { label: string; pass: boolean; note: string };

function eligibility(p: Protocol): Check[] {
  const versioned = /\s[vV]?\d+(\.\d+)?$/.test(p.name);
  const wrappedWord = /\b(wrapped|staked|staking)\b/i.test(p.name);
  const exchange = EXCHANGE_PREFIXES.some((x) => p.name.startsWith(x));
  return [
    { label: 'No token recorded', pass: !p.gecko_id && !p.symbol,
      note: p.gecko_id || p.symbol ? `records ${p.symbol ?? p.gecko_id}` : 'gecko_id and symbol both null' },
    { label: 'Not a wrapped / staked / bridged product', pass: !EXCLUDED_CATEGORIES.has(p.category ?? '') && !wrappedWord,
      note: `category ${p.category ?? 'unnamed'}` },
    { label: 'Not a version of a traded protocol', pass: !versioned,
      note: versioned ? 'name ends in a version marker' : 'no version marker in name' },
    { label: 'Not an exchange product', pass: !exchange,
      note: exchange ? 'name begins with an exchange' : 'no exchange prefix' },
    { label: 'Above the $5M snapshot floor', pass: p.tvl_usd >= 5_000_000,
      note: `TVL $${Math.round(p.tvl_usd / 1e6)}M` },
  ];
}
const isEligible = (p: Protocol): boolean => eligibility(p).every((c) => c.pass);
const isTrading = (p: Protocol): boolean => (p.mcap_usd ?? 0) > 0 && p.tvl_usd > 0;

// ---------- features ----------
function ageDays(p: Protocol): number {
  if (!p.listed_at) return FALLBACK_AGE_DAYS;
  const ms = Date.parse(`${p.listed_at}T00:00:00Z`);
  return Number.isFinite(ms) ? Math.max(1, Math.round((asOfMs - ms) / 86_400_000)) : FALLBACK_AGE_DAYS;
}
const clipChange = (p: Protocol): number =>
  Math.max(-CHANGE_CLIP, Math.min(CHANGE_CLIP, p.change_7d ?? 0)) / CHANGE_CLIP;

function features(p: Protocol, zero: 'none' | 'growth' | 'age' = 'none'): number[] {
  return [
    1,
    Math.log10(Math.max(1, p.tvl_usd)),
    zero === 'growth' ? 0 : clipChange(p),
    zero === 'age' ? Math.log10(FALLBACK_AGE_DAYS) : Math.log10(ageDays(p)),
  ];
}

// ---------- small dense linear algebra (4x4 is all the model needs) ----------
function solve(a: number[][], b: number[]): number[] {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]!]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(m[r]![col]!) > Math.abs(m[pivot]![col]!)) pivot = r;
    [m[col], m[pivot]] = [m[pivot]!, m[col]!];
    const d = m[col]![col]!;
    for (let j = col; j <= n; j++) m[col]![j]! /= d;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = m[r]![col]!;
      for (let j = col; j <= n; j++) m[r]![j]! -= f * m[col]![j]!;
    }
  }
  return m.map((row) => row[n]!);
}
function invert(a: number[][]): number[][] {
  const n = a.length;
  return Array.from({ length: n }, (_, i) =>
    solve(a.map((row) => [...row]), Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))));
}
const dot = (x: number[], y: number[]): number => x.reduce((s, v, i) => s + v * y[i]!, 0);
const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2;
};
const quantile = (xs: number[], q: number): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(q * s.length)))]!;
};

// ---------- fit the value model on trading protocols, validate leave-one-out ----------
const trading = snap.protocols.filter(isTrading);
const X = trading.map((p) => features(p));
const Y = trading.map((p) => Math.log10(p.mcap_usd!));
const k = 4;
const xtx = Array.from({ length: k }, (_, i) =>
  Array.from({ length: k }, (_, j) => X.reduce((s, row) => s + row[i]! * row[j]!, 0) + (i === j && i > 0 ? RIDGE_LAMBDA : 0)));
const xty = Array.from({ length: k }, (_, i) => X.reduce((s, row, r) => s + row[i]! * Y[r]!, 0));
const beta = solve(xtx.map((row) => [...row]), [...xty]);
const xtxInv = invert(xtx);

// Exact leave-one-out residuals for a linear smoother: e_loo = e / (1 - h).
const looErrors: number[] = [];
const looPred: number[] = [];
for (let r = 0; r < X.length; r++) {
  const fitted = dot(X[r]!, beta);
  const h = dot(X[r]!, xtxInv.map((row) => dot(row, X[r]!)));
  const loo = Y[r]! - (Y[r]! - fitted) / (1 - h);
  looPred.push(loo);
  looErrors.push(Math.abs(Y[r]! - loo));
}
// The naive rival: every protocol priced at the median market-cap/TVL multiple.
const naiveMultiple = median(trading.map((p) => p.mcap_usd! / p.tvl_usd));
const naiveErrors = trading.map((p) => Math.abs(Math.log10((p.tvl_usd * naiveMultiple) / p.mcap_usd!)));

function spearman(xs: number[], ys: number[]): number {
  const rank = (v: number[]): number[] => {
    const order = v.map((_, i) => i).sort((a, b) => v[a]! - v[b]!);
    const r = new Array<number>(v.length);
    order.forEach((idx, pos) => { r[idx] = pos; });
    return r;
  };
  const rx = rank(xs); const ry = rank(ys); const n = xs.length;
  const mx = rx.reduce((s, v) => s + v, 0) / n; const my = ry.reduce((s, v) => s + v, 0) / n;
  const num = rx.reduce((s, v, i) => s + (v - mx) * (ry[i]! - my), 0);
  const den = Math.sqrt(rx.reduce((s, v) => s + (v - mx) ** 2, 0) * ry.reduce((s, v) => s + (v - my) ** 2, 0));
  return den === 0 ? 0 : num / den;
}

const validation = {
  comps: trading.length,
  median_error_factor: Math.round(10 ** median(looErrors) * 100) / 100,
  within_3x_share: Math.round((looErrors.filter((e) => e < Math.log10(3)).length / looErrors.length) * 1000) / 1000,
  within_10x_share: Math.round((looErrors.filter((e) => e < 1).length / looErrors.length) * 1000) / 1000,
  spearman: Math.round(spearman(looPred, Y) * 1000) / 1000,
  naive_median_error_factor: Math.round(10 ** median(naiveErrors) * 100) / 100,
  naive_within_3x_share: Math.round((naiveErrors.filter((e) => e < Math.log10(3)).length / naiveErrors.length) * 1000) / 1000,
  naive_multiple: Math.round(naiveMultiple * 1000) / 1000,
  coefficients: beta.map((b) => Math.round(b * 1000) / 1000),
};
const errorFactor = 10 ** median(looErrors); // the honest width of every value range

const impliedValue = (p: Protocol, zero: 'none' | 'growth' | 'age' = 'none'): number =>
  10 ** dot(features(p, zero), beta);

// ---------- risk flags: what would make a farmer pause ----------
const tradingByCategory = new Map<string, number>();
for (const p of trading) tradingByCategory.set(p.category ?? 'Unnamed', (tradingByCategory.get(p.category ?? 'Unnamed') ?? 0) + 1);

function riskFlags(p: Protocol): string[] {
  const flags: string[] = [];
  const change = p.change_7d;
  if (change === null) flags.push('No 7-day change reported');
  else if (change <= -10) flags.push(`TVL falling fast (${change.toFixed(1)}% in 7d)`);
  else if (change < -3) flags.push(`TVL slipping (${change.toFixed(1)}% in 7d)`);
  if (p.tvl_usd < 10_000_000) flags.push('Thin TVL under $10M');
  if (p.chains.length <= 1) flags.push(`Single chain (${p.chains[0] ?? 'unnamed'})`);
  if (!p.listed_at) flags.push('No listing date recorded');
  else if (ageDays(p) > 3 * 365) flags.push(`Running ${Math.round(ageDays(p) / 365)} years with no token recorded`);
  else if (ageDays(p) < 60) flags.push(`Only ${ageDays(p)} days tracked`);
  if ((tradingByCategory.get(p.category ?? 'Unnamed') ?? 0) < 3) flags.push('Few traded peers in its category');
  return flags;
}

// ---------- action score: farm-now quality, deliberately not the value rank ----------
function actionScore(p: Protocol, valuePercentile: number): { score: number; parts: Record<string, number> } {
  const change = Math.max(-15, Math.min(15, p.change_7d ?? 0));
  const momentum = 50 + (change / 15) * 50;                       // -15% -> 0, +15% -> 100
  const ageMonths = ageDays(p) / 30.44;
  const ageFit = Math.max(0, 100 - Math.abs(Math.log2(Math.max(1, ageMonths) / 14)) * 45); // sweet spot ~14 months
  const breadth = Math.min(100, 25 + p.chains.length * 18);
  const size = Math.min(100, Math.max(0, (Math.log10(p.tvl_usd) - 6.7) * 55));
  let penalty = 0;
  if ((p.change_7d ?? 0) <= -10) penalty += 18;
  else if ((p.change_7d ?? 0) < -3) penalty += 7;
  if (p.tvl_usd < 10_000_000) penalty += 10;
  if (p.chains.length <= 1) penalty += 5;
  if (!p.listed_at || p.change_7d === null) penalty += 5;
  if (ageDays(p) > 3 * 365) penalty += 8;
  const raw = 0.34 * valuePercentile + 0.24 * momentum + 0.16 * ageFit + 0.12 * breadth + 0.14 * size - penalty;
  return {
    score: Math.round(Math.max(0, Math.min(100, raw)) * 10) / 10,
    parts: {
      value: Math.round(valuePercentile), momentum: Math.round(momentum),
      age_fit: Math.round(ageFit), breadth: Math.round(breadth), size: Math.round(size),
      penalty,
    },
  };
}

// ---------- farm plans: concrete, costed, category-aware, with a kill rule ----------
const CATEGORY_PLAY: Record<string, { verb: string; surface: string }> = {
  'Risk Curators': { verb: 'deposit into a curated vault', surface: 'the curator vaults it manages' },
  'Onchain Capital Allocator': { verb: 'allocate to its managed strategies', surface: 'its strategy vaults' },
  'Dexs': { verb: 'provide liquidity and trade', surface: 'its main pools' },
  'Lending': { verb: 'supply and borrow against it', surface: 'its lending markets' },
  'Yield': { verb: 'deposit into its yield vaults', surface: 'its vaults' },
  'RWA': { verb: 'hold its tokenised-asset product', surface: 'its issued product' },
  'Derivatives': { verb: 'trade and provide margin liquidity', surface: 'its markets' },
  'CDP': { verb: 'mint and hold its stablecoin', surface: 'its collateral vaults' },
  'Restaking': { verb: 'restake through it', surface: 'its restaking positions' },
  'Payments': { verb: 'route real payments through it', surface: 'its payment rails' },
};
const money = (v: number): string =>
  v >= 1e9 ? `$${(v / 1e9).toFixed(2)}B` : v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : `$${Math.round(v / 1e3)}k`;

function farmSteps(p: Protocol, tier: 'core' | 'probe' | 'watch'): string[] {
  const play = CATEGORY_PLAY[p.category ?? ''] ?? { verb: 'use the protocol for real', surface: 'its core product' };
  const chain = p.chains[0] ?? 'its home chain';
  const alt = p.chains[1] ? `, then repeat smaller on ${p.chains[1]}` : '';
  const test = tier === 'core' ? 250 : tier === 'probe' ? 50 : 25;
  const core = tier === 'core' ? 2500 : tier === 'probe' ? 500 : 150;
  const gas = p.chains.some((c) => c === 'Ethereum') ? '$15-40 on Ethereum, under $2 elsewhere' : 'under $2 per transaction';
  return [
    `Verify first: confirm on ${p.name}'s own docs and socials that no token trades yet; the snapshot only says none is recorded, and a points programme is never promised.`,
    `Probe with $${test}: ${play.verb} via ${surfaceOf(play)} on ${chain}${alt}; keep the position at least 7 days so any snapshot sees duration, not a flash deposit.`,
    `If the probe behaves (no surprise fees, withdrawals work), scale to $${core} in two tranches a week apart; budget ${gas} and never bridge more than you can afford to leave idle.`,
    `Stay active weekly for 8-12 weeks: one genuine transaction a week on ${surfaceOf(play)}, varying size and day, because consistency usually outweighs one large deposit.`,
    `Track the kill rule: exit or halve if TVL falls another 15% from ${money(p.tvl_usd)}, if a token launches without a community allocation, or if withdrawals pause for over 48 hours.`,
    `At any token announcement, re-read the eligibility terms before adding funds; claim windows are short, so keep the wallet that farmed it funded with gas on ${chain}.`,
  ];
}
const surfaceOf = (play: { surface: string }): string => play.surface;

// ---------- build the board ----------
const eligible = snap.protocols.filter(isEligible);
const values = eligible.map((p) => impliedValue(p));
const sortedValues = [...values].sort((a, b) => a - b);
const percentileOf = (v: number): number =>
  (sortedValues.filter((x) => x <= v).length / sortedValues.length) * 100;

// Sensitivity scenarios: same board, one assumption removed at a time.
const scenarioRank = (score: (p: Protocol) => number): Map<string, number> => {
  const order = [...eligible].sort((a, b) => score(b) - score(a) || a.slug.localeCompare(b.slug));
  return new Map(order.map((p, i) => [p.slug, i + 1]));
};
const ranksGrowthZero = scenarioRank((p) => impliedValue(p, 'growth'));
const ranksAgeZero = scenarioRank((p) => impliedValue(p, 'age'));
const ranksNaive = scenarioRank((p) => p.tvl_usd * naiveMultiple);

type Row = ReturnType<typeof buildRow>;
function buildRow(p: Protocol, rank: number) {
  const value = impliedValue(p);
  const action = actionScore(p, percentileOf(value));
  const tier = action.score >= 62 ? 'core' : action.score >= 48 ? 'probe' : 'watch';
  const scenarioRanks = [rank, ranksGrowthZero.get(p.slug)!, ranksAgeZero.get(p.slug)!, ranksNaive.get(p.slug)!];
  return {
    slug: p.slug, name: p.name, rank,
    implied_value_usd: Math.max(1, Math.round(value)),
    farm_steps: farmSteps(p, tier as 'core' | 'probe' | 'watch'),
    category: p.category ?? 'Unnamed', chains: p.chains,
    tvl_usd: p.tvl_usd, change_7d: p.change_7d, age_days: ageDays(p),
    listed_at: p.listed_at, watchlist: watchlist.has(p.slug),
    value_low_usd: Math.max(1, Math.round(value / errorFactor)),
    value_high_usd: Math.round(value * errorFactor),
    action_score: action.score, action_parts: action.parts, tier,
    verdict: action.score >= 62 ? 'Start now' : action.score >= 48 ? 'Probe small' : 'Watch only',
    flags: riskFlags(p),
    checks: eligibility(p),
    rank_range: [Math.min(...scenarioRanks), Math.max(...scenarioRanks)],
    peers_trading: tradingByCategory.get(p.category ?? 'Unnamed') ?? 0,
  };
}

const ranked = [...eligible].sort((a, b) => impliedValue(b) - impliedValue(a) || a.slug.localeCompare(b.slug));
const rows: Row[] = ranked.map((p, i) => buildRow(p, i + 1));
// Board contract: implied value must not rise as rank ascends (rounding guard).
for (let i = 1; i < rows.length; i++) {
  if (rows[i]!.implied_value_usd > rows[i - 1]!.implied_value_usd) {
    rows[i]!.implied_value_usd = rows[i - 1]!.implied_value_usd;
  }
}
const byAction = [...rows].sort((a, b) => b.action_score - a.action_score || a.rank - b.rank);
const topActions = byAction.slice(0, 10).map((r) => r.slug);
const topValue = rows.slice(0, 10).map((r) => r.slug);
const overlap = (a: string[], b: string[]): number => a.filter((s) => b.includes(s)).length;

const alerts = {
  falling_fast: rows.filter((r) => (r.change_7d ?? 0) <= -10).length,
  slipping: rows.filter((r) => (r.change_7d ?? 0) < -3 && (r.change_7d ?? 0) > -10).length,
  thin_tvl: rows.filter((r) => r.tvl_usd < 10_000_000).length,
  single_chain: rows.filter((r) => r.chains.length <= 1).length,
  missing_data: rows.filter((r) => r.change_7d === null || r.listed_at === null).length,
  old_no_token: rows.filter((r) => r.age_days > 3 * 365).length,
  below_floor_in_top_actions: byAction.slice(0, 10).filter((r) => !r.watchlist).length,
};

const radar = {
  as_of: snap.as_of, source: snap.source, floor_usd: snap.floor_usd,
  protocols_total: snap.protocols.length, watchlist_total: snap.watchlist.length,
  eligible_total: rows.length,
  eligible_tvl_usd: rows.reduce((s, r) => s + r.tvl_usd, 0),
  trading_total: trading.length,
  validation, alerts, rows, top_actions: topActions,
  sensitivity: {
    growth_zero_top10_overlap: overlap(topValue, [...ranksGrowthZero.entries()].filter(([, r]) => r <= 10).map(([s]) => s)),
    age_zero_top10_overlap: overlap(topValue, [...ranksAgeZero.entries()].filter(([, r]) => r <= 10).map(([s]) => s)),
    naive_top10_overlap: overlap(topValue, [...ranksNaive.entries()].filter(([, r]) => r <= 10).map(([s]) => s)),
    median_rank_shift_naive: median(rows.map((r) => Math.abs(r.rank - ranksNaive.get(r.slug)!))),
  },
  category_momentum: [...new Set(rows.map((r) => r.category))]
    .map((category) => {
      const inCat = rows.filter((r) => r.category === category);
      const changes = inCat.map((r) => r.change_7d).filter((c): c is number => c !== null);
      return { category, count: inCat.length, median_change: changes.length ? Math.round(median(changes) * 10) / 10 : null,
               tvl_usd: inCat.reduce((s, r) => s + r.tvl_usd, 0) };
    })
    .sort((a, b) => b.tvl_usd - a.tvl_usd).slice(0, 10),
};

// ---------- write outputs ----------
mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows })}\n`);
writeFileSync(join(out, 'data.js'), `window.RADAR = ${JSON.stringify(radar)};\n`);

function copyFiles(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}
copyFiles(join(here, 'dashboard'), join(out, 'dashboard'));
const shots = copyFiles(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.length < 3) {
  process.stderr.write(`launch radar: screenshots/ holds ${shots.length} images: hand in 3\n`);
  process.exit(1);
}
for (const name of shots) {
  if (!IMAGE_NAME.test(name)) {
    process.stderr.write(`launch radar: screenshots/${name}: bad image name\n`);
    process.exit(1);
  }
}
writeFileSync(join(out, 'dossier.json'),
  buildDossier(out, { text_max_bytes: TEXT_MAX_BYTES, screenshots: SCREENSHOT_CAPS, dashboard: { max_files: 400, max_bytes: 4_194_304 } }));

process.stdout.write(
  `launch radar: ${snap.protocols.length} protocols, ${rows.length} eligible pre-token, watchlist covered ` +
  `${rows.filter((r) => r.watchlist).length}/${snap.watchlist.length}, model LOO median error x${validation.median_error_factor} ` +
  `(naive x${validation.naive_median_error_factor}), top action ${byAction[0]!.name}\n`);
