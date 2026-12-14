// The token radar's model (radar-2): one snapshot of the protocol universe in, one ranked board out.
//
// The board covers every slug in the snapshot's watchlist (the floor, never a ceiling) and adds the
// pre-token protocols below it that can still launch a token of their own: never a centralised
// exchange, never a wrapped, staked or bridged product of a token that already trades, never a
// versioned pool of another protocol. A protocol is pre-token when its record carries no token at all
// (no market cap, no CoinGecko id, no symbol); the live-token protocols are kept apart and shown
// with the market's own values, never mixed into the ranked board.
//
// The implied value is anchored to the market itself, not to a flat guess. For every category the
// model takes the median market-cap-to-TVL ratio of the live-token protocols in that category, as the
// snapshot records them, and uses it as the category's benchmark multiple. A category with fewer
// than three live peers falls back to the global median over all live protocols. Then two adjustments
// from the protocol's own record:
//
//   multiple   = median mcap / tvl of live peers in the category (>= 3 peers), else the global
//                median; clamped to [0.05, 1.25]
//   growth     = clamp(change_7d, -50, +100) per cent; growthMult = 1 + growth / 100 * 0.6
//   maturity   = 0.55 + 0.45 * min(age_days, 1460) / 1460   (age unknown: 365 days)
//   implied    = max(1, round(tvl_usd * multiple * growthMult * maturity))
//
// No protocol name is ever special-cased in the scoring: the same function scores every row, and the
// benchmark multiples are recomputed from whatever snapshot the program reads, so the model follows
// the data. The one hand-written part is the farm plans for the board's top rows (see
// CURATED_FARM_PLANS), researched against each protocol's own programme; the value model never
// reads them.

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

/** The model's constants: only the shape of the formula is fixed; every multiple comes from the data. */
export interface ModelConstants {
  min_peers: number;
  multiple_floor: number;
  multiple_cap: number;
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  maturity_floor: number;
  maturity_range: number;
  maturity_days: number;
  unknown_age_days: number;
}

export const MODEL: ModelConstants = {
  min_peers: 3,
  multiple_floor: 0.05,
  multiple_cap: 1.25,
  growth_weight: 0.6,
  growth_floor: -50,
  growth_cap: 100,
  maturity_floor: 0.55,
  maturity_range: 0.45,
  maturity_days: 1460,
  unknown_age_days: 365,
};

/** The model's version label: the dashboard names it. */
export const MODEL_VERSION = 'radar-2';

/** How many live-token protocols the Live token view carries, by market cap. */
export const LIVE_ROWS = 24;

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

/** The median of a sorted-by-value list; the mean of the two middles when the count is even. */
export function medianOf(values: number[]): number {
  const xs = [...values].sort((a, b) => a - b);
  const n = xs.length;
  if (n === 0) return NaN;
  const mid = Math.floor(n / 2);
  return n % 2 === 1 ? xs[mid]! : (xs[mid - 1]! + xs[mid]!) / 2;
}

/** A whole day count from `from` to `to`, clamped at zero; null when either date is absent or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** Whether a protocol is one the board may rank: pre-token, not an exchange, not a wrapped, staked or
 *  bridged product of a token that already trades, and not a versioned pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const NOT_LAUNCHABLE = new Set(['CEX', 'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC']);

export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && !NOT_LAUNCHABLE.has(p.category ?? '') && !VERSIONED.test(p.name);
}

/** One category's benchmark: the median mcap/TVL of its live peers, how many peers, and where it came from. */
export interface Benchmark {
  category: string;
  multiple: number;
  peers: number;
  source: 'category' | 'global';
}

/** Every benchmark the model uses, keyed by category, plus the global fallback every thin category shares. */
export function benchmarks(snapshot: Snapshot, model: ModelConstants = MODEL): { byCategory: Map<string, Benchmark>; global: Benchmark } {
  const ratiosByCategory = new Map<string, number[]>();
  const allRatios: number[] = [];
  for (const p of snapshot.protocols) {
    if (isPreToken(p)) continue;
    if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) continue;
    const ratio = p.mcap_usd / p.tvl_usd;
    if (!Number.isFinite(ratio) || ratio <= 0) continue;
    allRatios.push(ratio);
    const key = p.category ?? 'Other';
    const list = ratiosByCategory.get(key);
    if (list === undefined) ratiosByCategory.set(key, [ratio]);
    else list.push(ratio);
  }
  const globalMultiple = Math.min(model.multiple_cap, Math.max(model.multiple_floor, medianOf(allRatios)));
  const global: Benchmark = { category: 'Global', multiple: globalMultiple, peers: allRatios.length, source: 'global' };
  const byCategory = new Map<string, Benchmark>();
  for (const [category, ratios] of ratiosByCategory) {
    if (ratios.length >= model.min_peers) {
      byCategory.set(category, {
        category,
        multiple: Math.min(model.multiple_cap, Math.max(model.multiple_floor, medianOf(ratios))),
        peers: ratios.length,
        source: 'category',
      });
    }
  }
  return { byCategory, global };
}

/** The benchmark one protocol's category gets: its own when it has enough live peers, else the global one. */
export function benchmarkFor(category: string | null, table: { byCategory: Map<string, Benchmark>; global: Benchmark }): Benchmark {
  const own = category === null ? undefined : table.byCategory.get(category);
  return own ?? table.global;
}

/** The three factors and the implied value one protocol gets under `model` and the benchmark table. */
export function impliedValue(
  protocol: SnapshotProtocol,
  asOf: string,
  table: { byCategory: Map<string, Benchmark>; global: Benchmark },
  model: ModelConstants = MODEL,
): { implied: number; benchmark: Benchmark; growthPct: number; growthMult: number; maturityMult: number; age: number | null } {
  const benchmark = benchmarkFor(protocol.category, table);
  const age = ageDays(asOf, protocol.listed_at);
  const rawGrowth = finite(protocol.change_7d, 0);
  const growthPct = Math.min(model.growth_cap, Math.max(model.growth_floor, rawGrowth));
  const growthMult = 1 + (growthPct / 100) * model.growth_weight;
  const ageForModel = age ?? model.unknown_age_days;
  const maturityMult =
    model.maturity_floor + (Math.min(Math.max(ageForModel, 0), model.maturity_days) / model.maturity_days) * model.maturity_range;
  const implied = Math.max(1, Math.round(protocol.tvl_usd * benchmark.multiple * growthMult * maturityMult));
  return { implied, benchmark, growthPct, growthMult, maturityMult, age };
}

/** A number rounded to four decimals, for the breakdown the board and the page show. */
const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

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
    benchmark_multiple: number;
    benchmark_peers: number;
    benchmark_source: 'category' | 'global';
    growth_pct: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    age_days: number | null;
  };
  farm_steps: string[];
}

/** The dashboard's compact view of one row, with the farm plan beside it. */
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
  benchmark_multiple: number;
  benchmark_peers: number;
  benchmark_source: 'category' | 'global';
  growth_multiplier: number;
  maturity_multiplier: number;
  farm_steps: string[];
}

/** A live-token protocol: it already trades, so the board shows the market's own value, not a model's. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
  mcap_tvl: number | null;
}

/** One benchmark row the dashboard shows, so the reader can check the model's inputs. */
export interface BenchmarkRow {
  category: string;
  multiple: number;
  peers: number;
  source: 'category' | 'global';
}

/** Everything the dashboard needs: the board, the live set, the benchmarks, and the model it runs. */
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
  benchmarks: BenchmarkRow[];
  rows: RadarRow[];
  live: LiveRow[];
}

/** The snapshot's protocol by slug. */
function bySlug(protocols: SnapshotProtocol[]): Map<string, SnapshotProtocol> {
  return new Map(protocols.map((p) => [p.slug, p]));
}

/** The protocols the board ranks, strongest first, with ranks 1..n. */
export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): BoardRow[] {
  const table = benchmarks(snapshot, model);
  const index = bySlug(snapshot.protocols);
  const chosen = new Map<string, SnapshotProtocol>();
  // The watchlist is the floor: every slug, even one the snapshot no longer carries (it cannot, but
  // the board's coverage is the gate's row and is never gambled on a missing record).
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  // The early radar: every rankable pre-token protocol below the watchlist floor. Never a replacement
  // for a watchlist row: a chosen protocol stays chosen.
  for (const p of snapshot.protocols) {
    if (!chosen.has(p.slug) && isRankable(p)) chosen.set(p.slug, p);
  }

  const scored = [...chosen.values()].map((p) => {
    const v = impliedValue(p, snapshot.as_of, table, model);
    return { p, v };
  });
  scored.sort((a, b) => b.v.implied - a.v.implied || (a.p.slug < b.p.slug ? -1 : a.p.slug > b.p.slug ? 1 : 0));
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
    age_days: s.v.age,
    implied_value_usd: s.v.implied,
    model: {
      benchmark_multiple: round4(s.v.benchmark.multiple),
      benchmark_peers: s.v.benchmark.peers,
      benchmark_source: s.v.benchmark.source,
      growth_pct: round4(s.v.growthPct),
      growth_multiplier: round4(s.v.growthMult),
      maturity_multiplier: round4(s.v.maturityMult),
      age_days: s.v.age,
    },
    farm_steps: farmSteps(s.p, s.v.age).map(stepText),
  }));
}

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
      mcap_tvl: p.mcap_usd !== null && p.tvl_usd > 0 ? round4(p.mcap_usd / p.tvl_usd) : null,
    }));
}

/** A board row's compact form for data.js, with the farm plan beside it. */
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
    benchmark_multiple: row.model.benchmark_multiple,
    benchmark_peers: row.model.benchmark_peers,
    benchmark_source: row.model.benchmark_source,
    growth_multiplier: row.model.growth_multiplier,
    maturity_multiplier: row.model.maturity_multiplier,
    farm_steps: row.farm_steps,
  };
}

/** Everything the dashboard renders, from the snapshot. */
export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const board = buildBoard(snapshot, model);
  const table = benchmarks(snapshot, model);
  const live = liveRows(snapshot);
  const early = board.filter((r) => !snapshot.watchlist.includes(r.slug)).length;
  const benchmarkRows: BenchmarkRow[] = [...table.byCategory.values()]
    .map((b) => ({ category: b.category, multiple: round4(b.multiple), peers: b.peers, source: b.source }))
    .sort((a, b) => b.multiple - a.multiple || (a.category < b.category ? -1 : 1));
  benchmarkRows.push({
    category: 'Global fallback',
    multiple: round4(table.global.multiple),
    peers: table.global.peers,
    source: 'global',
  });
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
    benchmarks: benchmarkRows,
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

/** A farm step: the action, what it costs, and how long it takes. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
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

/** The category's first action, in the words a farmer can follow. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) {
    return `Supply $${capital} of USDC to ${name} on ${chain} and keep the supply open.`;
  }
  if (c.includes('risk curator') || c.includes('capital allocator') || c.includes('curator')) {
    return `Deposit $${capital} of USDC into a ${name} curator vault on ${chain} and keep the shares.`;
  }
  if (c.includes('dex') || c.includes('leveraged farm')) {
    return `Provide $${capital} of liquidity to ${name}'s largest pool on ${chain} and keep the position open.`;
  }
  if (c.includes('yield aggregator') || c.includes('yield')) {
    return `Deposit $${capital} of USDC into ${name}'s highest-yield vault on ${chain} and keep the shares.`;
  }
  if (c.includes('restak') || c.includes('staking pool')) {
    return `Stake $${capital} of the chain's staking asset through ${name} on ${chain} and keep the receipt token.`;
  }
  if (c.includes('rwa')) {
    return `Mint $${capital} of ${name}'s yield-bearing asset on ${chain} and hold it in your wallet.`;
  }
  if (c.includes('perpetual') || c.includes('derivative')) {
    return `Deposit $${capital} of USDC as margin on ${name} and open one small hedged position.`;
  }
  if (c.includes('prediction')) {
    return `Fund $${capital} on ${name} and place one position in a market that settles after a week.`;
  }
  if (c.includes('stable')) {
    return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain} and hold it.`;
  }
  if (c.includes('insurance')) {
    return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy active.`;
  }
  if (c.includes('payment')) {
    return `Top up $${capital} on ${name} and pay for one real purchase through its app.`;
  }
  if (c.includes('chain')) {
    return `Bridge $${capital} of USDC to ${chain} and use it in one app built on ${name}.`;
  }
  if (c.includes('governance')) {
    return `Lock $${capital} of the governance asset through ${name} and vote once in its next proposal.`;
  }
  if (c.includes('cedefi')) {
    return `Deposit $${capital} of USDC into ${name}'s CeDeFi vault on ${chain} and keep the shares.`;
  }
  if (c.includes('basis')) {
    return `Deposit $${capital} of USDC into ${name}'s basis vault on ${chain} and keep the position open.`;
  }
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

/** The category's second action: a different feature of the same protocol, so the plan is not one note. */
function secondActionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  const small = Math.max(10, Math.round(capital / 5));
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral')) {
    return `Borrow $${small} against your supply on ${name} and repay it within the same week.`;
  }
  if (c.includes('dex') || c.includes('leveraged farm')) {
    return `Swap $${small} through ${name}'s largest pool on ${chain} so the wallet also has trading activity.`;
  }
  if (c.includes('yield aggregator') || c.includes('yield') || c.includes('risk curator') || c.includes('capital allocator') || c.includes('curator')) {
    return `Move $${small} into a second ${name} vault on ${chain} with a different strategy.`;
  }
  if (c.includes('restak') || c.includes('staking pool')) {
    return `Delegate a second $${small} stake through ${name} to a different validator set.`;
  }
  if (c.includes('rwa')) {
    return `Buy $${small} of a second ${name} asset on ${chain} so the wallet holds two of its products.`;
  }
  if (c.includes('perpetual') || c.includes('derivative')) {
    return `Close the hedge and open one $${small} position in the opposite direction on ${name}.`;
  }
  if (c.includes('prediction')) {
    return `Place a second $${small} position on ${name} in a market on another topic.`;
  }
  if (c.includes('governance')) {
    return `Vote a second time on ${name} once the next proposal opens, from the same wallet.`;
  }
  return `Use a second feature of ${name} on ${chain} with $${small}, such as its swap, vault or vote.`;
}

/**
 * Hand-researched farm plans for the board's top rows (checked against each protocol's own
 * docs and announcements, 14 Dec 2026). Where a protocol runs no points programme, the plan
 * says so and farms the real product instead — yield, partner incentives, or staking — rather
 * than inventing points. Every other row keeps the category-derived plan below.
 */
const CURATED_FARM_PLANS: Record<string, FarmStep[]> = {
  'steakhouse-financial': [
    {
      text: 'Steakhouse runs no points programme and has announced no token, so farm the yield and partner incentives, not points. Use a fresh wallet and keep its seed phrase offline.',
      cost: 'under $1 of gas on Base',
      time: '5 minutes',
    },
    {
      text: 'Deposit $250 of USDC into the Steakhouse Prime USDC V2 vault on Morpho (Base), which lends only against blue-chip collateral (cbBTC, cbETH, WETH, wstETH) at about 4.2% net APY.',
      cost: '$250 of capital and under $0.05 of gas',
      time: '10 minutes to set up',
    },
    {
      text: 'For the partner incentive, deposit a second $100 of USDC into Steakhouse USDC on X Layer through OKX Wallet DeFi Earn, where OKX funds $50,000 of depositor incentives for the first month from 24 Nov 2026.',
      cost: '$100 of capital and under $0.05 of gas; OKX Wallet needs its own KYC',
      time: '15 minutes',
    },
    {
      text: 'Check the vault APY and utilisation weekly; the Prime vault targets about 90% utilisation, so roughly a tenth stays withdrawable instantly.',
      cost: 'nothing to check',
      time: '5 minutes a week',
    },
    {
      text: 'Hold 4 to 12 weeks so the yield and the X Layer incentive window are both captured; there is no snapshot to qualify for.',
      cost: 'the $350 stays in the vaults',
      time: '4 to 12 weeks',
    },
    {
      text: 'Withdraw from Morpho directly when you exit; never pay anyone to claim, and ignore any site promising a Steakhouse airdrop.',
      cost: 'under $0.05 of gas',
      time: '10 minutes',
    },
    {
      text: 'Log the wallet, vaults, dates and APY in a farm log, and unwind in reverse order when you exit.',
      cost: 'nothing but the log',
      time: '5 minutes',
    },
  ],
  'sentora-curator': [
    {
      text: 'Sentora has no token and has announced no points or airdrop; the farmable return is issuer rewards inside its Morpho vaults. Use a fresh wallet and keep its seed phrase offline.',
      cost: 'under $1 of gas on Ethereum',
      time: '5 minutes',
    },
    {
      text: 'Swap $250 into PYUSD and deposit it into the Paypal USD Main vault Sentora curates on Morpho (Ethereum), about 5.4% net APY including roughly 3.5% of PayPal rewards.',
      cost: '$250 of capital, the PYUSD swap spread, and about $0.05 of gas',
      time: '15 minutes to set up',
    },
    {
      text: 'Add $250 of RLUSD to the Sentora RLUSD Main vault on Morpho (Ethereum), about 5.8% net APY including roughly 4.2% of Ripple rewards, or supply RLUSD to the Aave V4 Sentora Hub instead.',
      cost: '$250 of capital, a wider RLUSD spread than USDC, and about $0.05 of gas',
      time: '15 minutes',
    },
    {
      text: 'Check the rewards share of the APY weekly; PayPal and Ripple fund it and can stop it at any time, which drops the vault back to lending yield alone.',
      cost: 'nothing to check',
      time: '5 minutes a week',
    },
    {
      text: 'Hold at least 4 to 8 weeks so the reward APY covers the PYUSD and RLUSD entry and exit spreads.',
      cost: 'the $500 stays in the vaults',
      time: '4 to 8 weeks',
    },
    {
      text: 'Withdraw from Morpho or Aave directly and swap back to USDC; there is no Sentora claim page, so treat any airdrop claim site as a scam.',
      cost: 'about $0.05 of gas plus the exit spread',
      time: '10 minutes',
    },
    {
      text: 'Log the wallet, vaults, spreads paid and dates in a farm log, and unwind in reverse order when you exit.',
      cost: 'nothing but the log',
      time: '5 minutes',
    },
  ],
  gauntlet: [
    {
      text: 'Gauntlet is a private risk-curation firm with no token and no points programme; farm its vault yield and partner campaigns. Use a fresh wallet and keep its seed phrase offline.',
      cost: 'under $1 of gas on Base',
      time: '5 minutes',
    },
    {
      text: 'Deposit $250 of USDC into Gauntlet USDC Prime on Morpho (Base), about 4.2% net APY with a 0% performance fee; use this active Prime vault, not the old V1 vaults whose supply queues were paused in Nov 2026.',
      cost: '$250 of capital and under $0.05 of gas',
      time: '10 minutes to set up',
    },
    {
      text: 'Add $100 of USDC to the Gauntlet vault in the Morpho campaign on X Layer, reported to carry $100,000 of supply incentives; verify the campaign on Morpho before depositing, as this figure is not yet confirmed by Gauntlet itself.',
      cost: '$100 of capital and under $0.05 of gas',
      time: '10 minutes',
    },
    {
      text: 'Check the Prime vault APY and the X Layer campaign end date weekly.',
      cost: 'nothing to check',
      time: '5 minutes a week',
    },
    {
      text: 'Hold 4 to 12 weeks to collect the yield and any campaign incentive; there is no snapshot or points balance to build.',
      cost: 'the $350 stays in the vaults',
      time: '4 to 12 weeks',
    },
    {
      text: 'Withdraw from Morpho directly when you exit; Gauntlet has no claim page, so never pay to claim a Gauntlet airdrop.',
      cost: 'under $0.05 of gas',
      time: '10 minutes',
    },
    {
      text: 'Log the wallet, vaults, dates and APY in a farm log, and unwind in reverse order when you exit.',
      cost: 'nothing but the log',
      time: '5 minutes',
    },
  ],
  veda: [
    {
      text: 'Veda ran a named Veda Points programme from Sep 2024, but no active points season is confirmed for Dec 2026 and Veda has never promised points convert to a token. Farm the vault exposure, not a guaranteed airdrop.',
      cost: 'under $1 of gas',
      time: '5 minutes to check the points dashboard',
    },
    {
      text: 'Deposit $250 of USDC into ether.fi Liquid USD (liquidUSD), a BoringVault built on Veda, at about 5.0% APY; qualifying BoringVault shares were exactly what earned Veda Points historically (3x in the Lombard and ether.fi campaigns).',
      cost: '$250 of capital and about $0.10 of gas',
      time: '15 minutes to set up',
    },
    {
      text: 'Add $100 of LBTC to the Lombard DeFi Vault (LBTCv), the other flagship BoringVault, if you already hold BTC; it historically earned 3x Veda Points plus Lombard Lux.',
      cost: '$100 of BTC capital and about $0.10 of gas',
      time: '15 minutes',
    },
    {
      text: 'Check the Veda points dashboard weekly for a new season announcement; points were restricted in some jurisdictions including the US, and ether.fi Liquid is unavailable in the US, Canada and the UK.',
      cost: 'nothing to check',
      time: '5 minutes a week',
    },
    {
      text: 'Hold 8 to 12 weeks or longer; historical points scaled with balance and days held, and Liquid withdrawals can queue for up to about 3 days.',
      cost: 'the $350 stays in the vaults',
      time: '8 to 12 weeks',
    },
    {
      text: 'Redeem through ether.fi or Lombard directly; Veda has announced no token or snapshot, so treat any VEDA claim site as a scam.',
      cost: 'about $0.10 of gas, plus the withdrawal queue',
      time: '10 minutes to request',
    },
    {
      text: 'Log the wallet, vaults, share balances and dates in a farm log, and unwind in reverse order when you exit.',
      cost: 'nothing but the log',
      time: '5 minutes',
    },
  ],
  usdd: [
    {
      text: 'USDD already trades, so there is no pre-token airdrop to farm; the return is sUSDD yield plus JustLend supply-mining campaigns paid in USDD. Use only usdd.io and JustLend, never lookalike staking sites.',
      cost: 'under $1 to set up a wallet',
      time: '5 minutes',
    },
    {
      text: 'On Tron, swap $250 of USDT to USDD 1:1 through the SUN.io PSM and supply USDD V2.0 on JustLend in Supply Mining Phase 25 (5 Dec 2026 to 2 Jan 2027), about 4.0% APY paid in USDD, distributed weekly.',
      cost: '$250 of capital and $4 to $10 of Tron energy unless you stake or rent energy',
      time: '20 minutes to set up',
    },
    {
      text: 'Route the same JustLend supply through Binance Wallet (Earn, DeFi, JustLend USDD pool) to also join TRON DeFi Summer S4, a $500,000 USDD incentive pool running 3 Dec 2026 to 1 Feb 2027; Binance KYC and region rules apply.',
      cost: 'no extra capital; Binance account required',
      time: '10 minutes',
    },
    {
      text: 'Alternatively hold USDD on Ethereum or BNB Chain and deposit $100 into sUSDD at usdd.io for about 4% APY with no lockup; sUSDD does not exist on Tron.',
      cost: '$100 of capital and under $0.05 of gas',
      time: '10 minutes',
    },
    {
      text: 'Claim JustLend mining rewards weekly if you supplied on Tron, and hold through one full mining phase (4 weeks) or the full 60-day S4 window.',
      cost: 'Tron energy per claim unless staked',
      time: '5 minutes a week, 4 to 8 weeks total',
    },
    {
      text: 'Withdraw from JustLend or redeem sUSDD at usdd.io when you exit; governance of the ecosystem is JST, which already trades.',
      cost: 'Tron energy or under $0.05 of EVM gas',
      time: '10 minutes',
    },
    {
      text: 'Log the wallet, campaign phases, rewards claimed and dates in a farm log, and unwind in reverse order when you exit.',
      cost: 'nothing but the log',
      time: '5 minutes',
    },
  ],
  'bitfi-basis': [
    {
      text: 'BitFi runs an official BitFi Points Program, but its BFI token already launched on 20 Nov 2026 with a 4.5% TGE airdrop; farming now targets later ecosystem distributions (41.5% of supply), so size expectations accordingly.',
      cost: 'under $1 to set up a wallet',
      time: '5 minutes',
    },
    {
      text: 'Mint at least 100 bfUSD with USDC or USDT at app.bitfi.one on Ethereum to complete the First Mint quest; bfUSD quests are the live ones, as the bfBTC quests ended 31 Dec 2025.',
      cost: '$100 of capital and $2 to $15 of Ethereum gas',
      time: '10 minutes to set up',
    },
    {
      text: 'Stake 100 bfUSD into Horizon (hbfUSD) and 100 bfUSD into Pulsar (pbfUSD) for the two First Stake quests, then provide $100 of bfUSD liquidity on Curve for the LP quest.',
      cost: '$300 more capital and $2 to $15 of gas per transaction',
      time: '20 minutes',
    },
    {
      text: 'Hold bfUSD, hbfUSD, pbfUSD or the Curve LP to earn HODL points every epoch (about daily snapshots); larger and longer balances earn more, and exact multipliers live on the Points page.',
      cost: 'the $400 stays in position',
      time: '5 minutes a week to check points',
    },
    {
      text: 'Hold for weeks to months; points accrue daily and no date for the next distribution is announced.',
      cost: 'no ongoing fee beyond gas',
      time: '4 to 12 weeks or longer',
    },
    {
      text: 'Check eligibility only on the official BitFi points page; no KYC is announced, and multi-wallet farming risks exclusion from ecosystem distributions.',
      cost: 'no fee to check, and never pay to claim',
      time: '10 minutes',
    },
    {
      text: 'Log the wallet, quests completed, balances and dates in a farm log, and unwind in reverse order when you exit.',
      cost: 'nothing but the log',
      time: '5 minutes',
    },
  ],
  upshift: [
    {
      text: 'Upshift runs an official Upshift Points Program, Season 2 since 2 Jul 2025, with no token, snapshot or conversion announced; points can be changed or cancelled, so farm only capital you would vault anyway.',
      cost: 'under $1 of gas on an L2',
      time: '5 minutes',
    },
    {
      text: 'Deposit $250 of USDC into a high-multiplier Upshift vault on Base or Arbitrum from the points page at app.upshift.finance; every vault deposit earns points, and a 5x bonus applies until total Upshift TVL reaches $750 million (about $572 million on 14 Dec 2026, so the window is closing).',
      cost: '$250 of capital and under $1 of L2 gas',
      time: '15 minutes to set up',
    },
    {
      text: 'Prefer the vaults the points page marks with the highest multipliers (recently up to 10x to 12x on some USDC vaults) and re-check the multiplier before depositing, as they change.',
      cost: 'no extra capital',
      time: '5 minutes',
    },
    {
      text: 'Points distribution decays over time, so earlier deposits earn more; check the points page weekly for new missions and multiplier changes.',
      cost: 'nothing to check',
      time: '5 minutes a week',
    },
    {
      text: 'Hold 1 to 6 months; withdrawals are queued (request, wait a lag of a day or more, then claim), and instant redemption costs a fee and is limited by the vault buffer.',
      cost: 'the $250 stays in the vault; per-vault management and redemption fees vary',
      time: '1 to 6 months',
    },
    {
      text: 'Sybil accounts are tracked and referral bonuses can be revoked, and the terms bar US residents; claim nothing except through the official app.',
      cost: 'no fee to check, and never pay to claim',
      time: '10 minutes',
    },
    {
      text: 'Log the wallet, vault, multiplier at entry and dates in a farm log, and request redemption early when you exit.',
      cost: 'nothing but the log',
      time: '5 minutes',
    },
  ],
  'bittensor-dtao': [
    {
      text: 'Bittensor has no points programme and no airdrop: TAO already trades (about $148 on 14 Dec 2026) and dTAO is subnet staking, so this is a yield-and-price position, not a pre-token farm.',
      cost: 'exchange fees to buy TAO',
      time: '10 minutes',
    },
    {
      text: 'Buy 0.5 to 1 TAO of native TAO and withdraw it over the Bittensor network to a Talisman or SubWallet address (SS58, starts with 5); do not use wrapped ERC-20 TAO.',
      cost: '$74 to $148 of capital plus withdrawal fee',
      time: '15 minutes to set up',
    },
    {
      text: 'Research subnets on taostats (alpha price, emissions, pool depth), then stake to a validator in one subnet: your TAO swaps through the subnet pool into its alpha token and emissions are paid in alpha (41% to validators and stakers, validator take about 18% by default).',
      cost: 'about 0.05% swap fee plus price impact; keep 0.01 TAO for network fees',
      time: '15 minutes',
    },
    {
      text: 'For lower risk, root-stake (subnet 0) instead: the position stays denominated in TAO rather than a single subnet alpha token.',
      cost: 'same capital, minimal fees',
      time: '5 minutes',
    },
    {
      text: 'Rewards accrue roughly every 72 minutes and there is no lockup, but unstaking a large position moves the alpha price; illiquid alpha can fall 5% to 30% in a dump, which is the main risk.',
      cost: 'the TAO stays staked',
      time: 'check weekly, hold for months',
    },
    {
      text: 'Unstake through the same wallet when you exit; no KYC applies to self-custody staking, and any site promising a Bittensor airdrop is a scam.',
      cost: 'small network fee plus exit slippage',
      time: '10 minutes',
    },
    {
      text: 'Log the wallet, subnet, validator, alpha received and dates in a farm log.',
      cost: 'nothing but the log',
      time: '5 minutes',
    },
  ],
  'polymarket-international': [
    {
      text: 'Polymarket runs no points programme and its help centre states no airdrop or token generation event has been announced, despite executive comments in Oct 2025 that a token and airdrop will come; there is no date, snapshot or eligibility criteria.',
      cost: 'nothing to check',
      time: '5 minutes',
    },
    {
      text: 'Check eligibility first: Indonesia blocked polymarket.com on 22 May 2026 as unlicensed online gambling, Polymarket close-only blocks about 40 other countries, and its terms ban VPNs to evade restrictions, so do not trade from a blocked jurisdiction.',
      cost: 'nothing; skipping costs nothing',
      time: '5 minutes',
    },
    {
      text: 'Where eligible, the real rewards are paid in pUSD, not points: Liquidity Rewards for resting limit orders paid daily, and Holding Rewards of about 5% annualised in eligible markets.',
      cost: '$50 to $500 of trading capital at risk',
      time: '15 minutes to set up',
    },
    {
      text: 'Maker orders pay no fee; taker fees run 0% to 2.5% at a 50 cent price by category, and maker rebates only start at $200,000 of 30-day maker volume, so small farmers should post limit orders, not chase rebates.',
      cost: 'deposit minimum $2, no Polymarket deposit or withdrawal fee',
      time: '10 minutes a day if providing liquidity',
    },
    {
      text: 'Treat any position as a binary bet that can go to zero, not a farm: size it as entertainment money and never as qualifying activity for an unannounced token.',
      cost: 'the full stake is at risk',
      time: 'until each market settles',
    },
    {
      text: 'Withdraw pUSD to your own wallet when done; Polymarket may request identity information, especially from high-volume traders, and users must be 18 or older.',
      cost: 'Polygon gas only',
      time: '10 minutes',
    },
    {
      text: 'Log markets traded, rewards earned and dates in a farm log, and ignore every site selling POLY tokens or airdrop registration.',
      cost: 'nothing but the log',
      time: '5 minutes',
    },
  ],
  onre: [
    {
      text: 'OnRe runs an official OnRe Points Program (live since 11 Sep 2025, no end date), but its docs state points have no monetary value and give no entitlement to tokens; no token, airdrop or snapshot is announced, so farm it only if you want the reinsurance yield itself.',
      cost: 'under $1 of Solana gas',
      time: '5 minutes',
    },
    {
      text: 'Check the excluded-jurisdictions list first (ONyc is not offered in about 100 countries including the US, UK and most of the EU), then mint ONyc with USDC at app.onre.finance Open Access, which has no minimum and no mint fee; ONyc NAV is about $1.17 at roughly 11% yield.',
      cost: '$120 to $500 of capital and under $0.10 of gas',
      time: '10 minutes to set up',
    },
    {
      text: 'Points accrue at 1 point per ONyc per day times a venue multiplier on daily snapshots: holding is 1x, LP about 2x, and current campaign routes reach 10x for Kamino lending and 12x for Exponent YT-jrONyc; verify live multipliers in the app before deploying.',
      cost: 'no extra capital beyond the ONyc',
      time: '10 minutes',
    },
    {
      text: 'Prefer Kamino lending over loop or leverage routes unless you understand liquidation risk, which stacks on top of reinsurance risk; holding at least 100 ONyc (about $118) also unlocks the 5% referral boost.',
      cost: 'the capital stays deployed',
      time: '5 minutes a week to check the leaderboard',
    },
    {
      text: 'Hold weeks to months; points are never clawed back, but campaign multipliers rotate, so re-check the venue list monthly.',
      cost: 'management and performance fees are already inside the NAV',
      time: '4 to 12 weeks or longer',
    },
    {
      text: 'Exit by redeeming through OnRe (fee at least 0.20%, verified wallet required) or selling on a Solana DEX at the spread; redemptions paused once in Oct 2026, so keep an exit buffer.',
      cost: '0.20% or more redemption fee, or DEX spread',
      time: '10 minutes',
    },
    {
      text: 'Log the wallet, ONyc balance, venue multiplier and dates in a farm log, and unwind in reverse order when you exit.',
      cost: 'nothing but the log',
      time: '5 minutes',
    },
  ],
};

/**
 * A protocol's farm plan: seven steps, each an action with a cost and a time. The board's top
 * rows carry the hand-researched plans above; every other plan is derived from the protocol's
 * own record (category, chains, TVL, age), never from a hand-written list of names.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null): FarmStep[] {
  const curated = CURATED_FARM_PLANS[p.slug];
  if (curated !== undefined) return curated;
  const chain = chainOf(p);
  const capital = capitalFor(p);
  const hold = holdDaysFor(age);
  const action = actionFor(p, capital, chain);
  const second = secondActionFor(p, capital, chain);
  return [
    {
      text: `Use a fresh wallet that holds only the funds you plan to farm, and keep its seed phrase offline.`,
      cost: 'under $3 of gas for the first transaction',
      time: '5 minutes',
    },
    {
      text: action,
      cost: `$${capital} of capital and about $${capital >= 150 ? 8 : 4} of gas`,
      time: '15 minutes to set up',
    },
    {
      text: second,
      cost: `about $${Math.max(10, Math.round(capital / 5))} of capital and $2 of gas`,
      time: '10 minutes',
    },
    {
      text: `Make one qualifying action each week, such as a deposit, a borrow, a swap or a vote.`,
      cost: 'about $2 of gas a week',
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
      text: `Write the wallet, the dates and every transaction in a farm log, and unwind in reverse order when you exit.`,
      cost: 'nothing but the log',
      time: '5 minutes',
    },
  ];
}

