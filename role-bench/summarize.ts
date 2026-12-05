import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROLE_PATTERN = /^[\w-]+$/;
const CASE_NAME_PATTERN = /^[\w-]+$/;
const CATEGORY_PATTERN = /^[a-z_]+$/;
const SNAPSHOT_DIGEST_PATTERN = /^[0-9a-f]{64}$/;
/** Pre-protocol samples carry no `protocol` field; they are graded against the live case.json files. */
const LEGACY_PROTOCOL = 'legacy';
/** Direct runs carry their own snapshot digest and case catalog; the live case.json files are never consulted. */
const DIRECT_PROTOCOL = 'direct-v1';
const CATALOG_ENTRY_KEYS: ReadonlySet<string> = new Set(['name', 'turnCount', 'group']);
const PROCESS_STATUSES = ['exited', 'timeout', 'error'] as const;
const GENERAL_ASSISTANT = 'general-assistant';
const GROUP_WEIGHTS = { review: 0.45, release: 0.35, diagnosis: 0.2 } as const;
const SCORE_SCALE = '0..1' as const;
/** Weighted pass rates are float sums; equal rates must not split on rounding noise. */
const SCORE_EPSILON = 1e-9;
const EXIT_INVALID_INPUT = 2;
const EXIT_USAGE = 64;

type Verdict = 'pass' | 'fail' | 'invalid';
type CaseGroup = keyof typeof GROUP_WEIGHTS;
type Protocol = typeof LEGACY_PROTOCOL | typeof DIRECT_PROTOCOL;
const PROTOCOL_ORDER: readonly Protocol[] = [LEGACY_PROTOCOL, DIRECT_PROTOCOL];

interface CaseSpec {
  readonly name: string;
  readonly turnCount: number;
  readonly group: CaseGroup | undefined;
}

interface TurnCheck {
  readonly turn: number;
  readonly passed: boolean;
}

interface TurnRecord {
  readonly turn: number;
  readonly scopePassed: boolean | undefined;
  readonly checks: readonly TurnCheck[] | undefined;
  readonly childInputTokens: number | undefined;
  readonly childOutputTokens: number | undefined;
  readonly childReads: number | undefined;
  readonly durationMs: number | undefined;
}

interface SampleBody {
  readonly caseName: string;
  readonly candidateRef: string | null;
  readonly verdict: Verdict;
  readonly category: string | undefined;
  readonly totalDurationMs: number;
  readonly turns: readonly TurnRecord[];
}

interface LegacySample extends SampleBody {
  readonly protocol: typeof LEGACY_PROTOCOL;
  readonly dispatcherRef: string | null;
}

interface DirectSample extends SampleBody {
  readonly protocol: typeof DIRECT_PROTOCOL;
  readonly snapshotDigest: string | null;
  readonly caseCatalog: readonly CaseSpec[] | null;
}

type Sample = LegacySample | DirectSample;

interface LoadedSamples {
  /** Live case.json files; loaded only when legacy samples are present. */
  readonly liveCases: readonly CaseSpec[] | null;
  readonly snapshots: ReadonlyMap<string, readonly CaseSpec[]>;
  readonly samples: readonly Sample[];
}

/** Legacy groups are keyed by dispatcher; direct groups by snapshot, with no dispatcher at all. */
type GroupIdentity =
  | { readonly protocol: typeof LEGACY_PROTOCOL; readonly snapshotDigest: null; readonly dispatcherRef: string }
  | { readonly protocol: typeof DIRECT_PROTOCOL; readonly snapshotDigest: string };

interface SuccessTokens {
  readonly input: number | null;
  readonly output: number | null;
}

interface CaseSummary {
  readonly case: string;
  readonly group?: CaseGroup;
  readonly valid: number;
  readonly pass: number;
  readonly fail: number;
  readonly invalid: number;
  readonly failCategories: Record<string, number>;
  readonly invalidCategories: Record<string, number>;
  readonly firstTurnPass: number;
  readonly laterTurnRegression: number | null;
  /** End to end, including workspace setup and hidden grading. */
  readonly successMedianDurationMs: number | null;
  /** Sum of per-turn dispatch process time only; excludes grading. */
  readonly successMedianDispatchMs: number | null;
  readonly successDispatchKnown: number;
  readonly successMedianReads: number | null;
  readonly successReadsKnown: number;
  readonly successTokens: readonly SuccessTokens[];
}

type GroupSummary = GroupIdentity & GroupBody;

interface GroupBody {
  readonly candidateRef: string;
  readonly status: 'complete' | 'incomplete';
  readonly incompleteReasons: readonly string[];
  readonly repeats: number | null;
  readonly score: number | null;
  readonly groupScores: Record<CaseGroup, number> | null;
  readonly cases: readonly CaseSummary[];
}

interface RankingEntry {
  readonly rank: number;
  readonly candidateRef: string;
  readonly score: number;
  readonly tied: boolean;
}

type RankingBoard = GroupIdentity & {
  readonly repeats: number;
  readonly scoreScale: typeof SCORE_SCALE;
  readonly entries: readonly RankingEntry[];
};

/** Messages name only files and fields; raw values never reach stderr. */
class InputError extends Error {}

function fail(message: string): never {
  throw new InputError(message);
}

function usage(): never {
  process.stderr.write('usage: node role-bench/summarize.ts <role> <result-dir>\n');
  process.exit(EXIT_USAGE);
}

function asRecord(value: unknown, where: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(`${where}: expected an object`);
  return value as Record<string, unknown>;
}

function readJson(path: string, where: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    fail(`${where}: unreadable or malformed JSON`);
  }
}

function optionalCount(value: unknown, where: string): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || (value as number) < 0) fail(`${where}: expected a non-negative integer`);
  return value as number;
}

function optionalBoolean(value: unknown, where: string): boolean | undefined {
  if (value === undefined || typeof value === 'boolean') return value;
  fail(`${where}: expected a boolean`);
}

function loadLiveCases(role: string, roleDir: string): readonly CaseSpec[] {
  const casesDir = join(roleDir, 'cases');
  if (!existsSync(casesDir)) fail(`role ${role}: cases directory not found`);
  const names = readdirSync(casesDir).filter((name) => statSync(join(casesDir, name)).isDirectory()).sort();
  if (names.length === 0) fail(`role ${role}: no cases`);
  return names.map((name) => {
    const where = `case ${name}/case.json`;
    const spec = asRecord(readJson(join(casesDir, name, 'case.json'), where), where);
    const { turns, group } = spec;
    if (!Array.isArray(turns) || turns.length === 0) fail(`${where}: turns must be a non-empty array`);
    if (role !== GENERAL_ASSISTANT) return { name, turnCount: turns.length, group: undefined };
    if (typeof group !== 'string' || !Object.hasOwn(GROUP_WEIGHTS, group)) fail(`${where}: invalid group`);
    return { name, turnCount: turns.length, group: group as CaseGroup };
  });
}

function parseCatalogEntry(role: string, value: unknown, where: string): CaseSpec {
  const entry = asRecord(value, where);
  if (Object.keys(entry).some((key) => !CATALOG_ENTRY_KEYS.has(key))) fail(`${where}: unknown field`);
  const { name, turnCount, group } = entry;
  if (typeof name !== 'string' || !CASE_NAME_PATTERN.test(name)) fail(`${where}.name: invalid`);
  if (!Number.isSafeInteger(turnCount) || (turnCount as number) < 1) fail(`${where}.turnCount: expected a positive integer`);
  if (role !== GENERAL_ASSISTANT) {
    if (group !== undefined) fail(`${where}.group: only ${GENERAL_ASSISTANT} cases carry a group`);
    return { name, turnCount: turnCount as number, group: undefined };
  }
  if (typeof group !== 'string' || !Object.hasOwn(GROUP_WEIGHTS, group)) fail(`${where}.group: invalid`);
  return { name, turnCount: turnCount as number, group: group as CaseGroup };
}

/** Returns the catalog sorted by name so that order alone never makes two snapshots look different. */
function parseCaseCatalog(role: string, value: unknown, where: string): readonly CaseSpec[] {
  if (!Array.isArray(value) || value.length === 0) fail(`${where}: expected a non-empty array`);
  const catalog = value
    .map((entry: unknown, index) => parseCatalogEntry(role, entry, `${where}[${index}]`))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (new Set(catalog.map(({ name }) => name)).size !== catalog.length) fail(`${where}: duplicate case name`);
  if (role === GENERAL_ASSISTANT) {
    const missing = (Object.keys(GROUP_WEIGHTS) as CaseGroup[]).filter((group) => !catalog.some((spec) => spec.group === group));
    if (missing.length > 0) fail(`${where}: no case for group ${missing.join(', ')}`);
  }
  return catalog;
}

function sameCatalog(a: readonly CaseSpec[], b: readonly CaseSpec[]): boolean {
  return a.length === b.length && a.every((spec, index) =>
    spec.name === b[index].name && spec.turnCount === b[index].turnCount && spec.group === b[index].group);
}

function parseChecks(value: unknown, where: string): readonly TurnCheck[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) fail(`${where}.checks: expected an array`);
  return value.map((item: unknown, index) => {
    const check = asRecord(item, `${where}.checks[${index}]`);
    const turn = optionalCount(check.turn, `${where}.checks[${index}].turn`);
    if (turn === undefined || typeof check.passed !== 'boolean') fail(`${where}.checks[${index}]: invalid check`);
    return { turn, passed: check.passed };
  });
}

function parseTurn(value: unknown, where: string): TurnRecord {
  const record = asRecord(value, where);
  const turn = optionalCount(record.turn, `${where}.turn`);
  if (turn === undefined || turn < 1) fail(`${where}.turn: expected a positive integer`);
  if (!PROCESS_STATUSES.some((status) => status === record.processStatus)) fail(`${where}.processStatus: unknown`);
  return {
    turn,
    scopePassed: optionalBoolean(record.scopePassed, `${where}.scopePassed`),
    checks: parseChecks(record.checks, where),
    childInputTokens: optionalCount(record.childInputTokens, `${where}.childInputTokens`),
    childOutputTokens: optionalCount(record.childOutputTokens, `${where}.childOutputTokens`),
    childReads: optionalCount(record.childReads, `${where}.childReads`),
    durationMs: optionalCount(record.durationMs, `${where}.durationMs`),
  };
}

function nullableRef(value: unknown, where: string): string | null {
  if (value === null || (typeof value === 'string' && value.length > 0)) return value;
  fail(`${where}: expected a non-empty string or null`);
}

function parseVerdict(sample: Record<string, unknown>, file: string): Pick<Sample, 'verdict' | 'category'> {
  const { verdict, category, pass } = sample;
  if (verdict !== 'pass' && verdict !== 'fail' && verdict !== 'invalid') fail(`${file}: unknown verdict`);
  if (pass !== (verdict === 'pass')) fail(`${file}: pass disagrees with verdict`);
  if (verdict === 'pass') {
    if (category !== undefined) fail(`${file}: passing sample carries a category`);
    return { verdict, category: undefined };
  }
  if (typeof category !== 'string' || !CATEGORY_PATTERN.test(category)) fail(`${file}: invalid category`);
  return { verdict, category };
}

/**
 * A missing `protocol` means legacy only when no direct-run field is present either:
 * a direct sample that lost its protocol tag must never be graded against the live case list.
 */
function parseProtocol(sample: Record<string, unknown>, file: string): Protocol {
  if (sample.protocol === DIRECT_PROTOCOL) return DIRECT_PROTOCOL;
  if (sample.protocol !== undefined) fail(`${file}.protocol: unknown`);
  if (Object.hasOwn(sample, 'snapshotDigest') || Object.hasOwn(sample, 'caseCatalog')) {
    fail(`${file}: carries direct-run fields without protocol ${DIRECT_PROTOCOL}`);
  }
  return LEGACY_PROTOCOL;
}

function parseSnapshotDigest(value: unknown, where: string): string | null {
  if (value === null || (typeof value === 'string' && SNAPSHOT_DIGEST_PATTERN.test(value))) return value;
  fail(`${where}: expected 64 lowercase hex characters or null`);
}

function parseTurns(sample: Record<string, unknown>, spec: CaseSpec | null, verdict: Verdict, file: string): readonly TurnRecord[] {
  if (!Array.isArray(sample.turns)) fail(`${file}.turns: expected an array`);
  const turns = sample.turns.map((turn: unknown, index) => parseTurn(turn, `${file}.turns[${index}]`));
  if (turns.some(({ turn }, index) => turn !== index + 1)) fail(`${file}.turns: out of order`);
  if (spec === null) return turns;
  if (turns.length > spec.turnCount) fail(`${file}.turns: more turns than the case defines`);
  if (verdict === 'pass' && (turns.length !== spec.turnCount || !turns.every(turnPassed))) {
    fail(`${file}: passing sample has an incomplete or failing turn`);
  }
  return turns;
}

function findCase(catalog: readonly CaseSpec[], caseName: unknown, file: string, listName: string): CaseSpec {
  const spec = catalog.find(({ name }) => name === caseName);
  if (!spec) fail(`${file}: case is not in ${listName}`);
  return spec;
}

function parseBody(
  sample: Record<string, unknown>, spec: CaseSpec | null, caseName: string, file: string,
): SampleBody {
  const { verdict, category } = parseVerdict(sample, file);
  const candidateRef = nullableRef(sample.candidateRef, `${file}.candidateRef`);
  if (verdict !== 'invalid' && candidateRef === null) fail(`${file}: graded sample lacks candidateRef`);
  const totalDurationMs = optionalCount(sample.totalDurationMs, `${file}.totalDurationMs`);
  if (totalDurationMs === undefined) fail(`${file}.totalDurationMs: missing`);
  const turns = parseTurns(sample, spec, verdict, file);
  return { caseName, candidateRef, verdict, category, totalDurationMs, turns };
}

function parseLegacySample(sample: Record<string, unknown>, liveCases: readonly CaseSpec[], file: string): LegacySample {
  const spec = findCase(liveCases, sample.case, file, "this role's case list");
  const body = parseBody(sample, spec, spec.name, file);
  const dispatcherRef = nullableRef(sample.dispatcherRef, `${file}.dispatcherRef`);
  if (body.verdict !== 'invalid' && dispatcherRef === null) fail(`${file}: graded sample lacks dispatcherRef`);
  return { ...body, protocol: LEGACY_PROTOCOL, dispatcherRef };
}

/** Invalid direct samples may lack both snapshot fields; a graded one must carry both. */
function parseDirectSample(role: string, sample: Record<string, unknown>, file: string): DirectSample {
  if (sample.dispatcherRef !== null) fail(`${file}.dispatcherRef: direct runs have no dispatcher`);
  const snapshotDigest = parseSnapshotDigest(sample.snapshotDigest, `${file}.snapshotDigest`);
  const caseCatalog = sample.caseCatalog === null ? null : parseCaseCatalog(role, sample.caseCatalog, `${file}.caseCatalog`);
  if ((snapshotDigest === null) !== (caseCatalog === null)) fail(`${file}: snapshotDigest and caseCatalog must both be set or both null`);
  if (typeof sample.case !== 'string' || !CASE_NAME_PATTERN.test(sample.case)) fail(`${file}.case: invalid`);
  const spec = caseCatalog === null ? null : findCase(caseCatalog, sample.case, file, 'its caseCatalog');
  const body = parseBody(sample, spec, sample.case, file);
  if (body.verdict !== 'invalid' && snapshotDigest === null) fail(`${file}: graded sample lacks snapshotDigest`);
  return { ...body, protocol: DIRECT_PROTOCOL, snapshotDigest, caseCatalog };
}

/** One digest names one case catalog; a disagreement means the samples cannot be scored together. */
function collectSnapshots(samples: readonly Sample[]): ReadonlyMap<string, readonly CaseSpec[]> {
  const snapshots = new Map<string, readonly CaseSpec[]>();
  for (const sample of samples) {
    if (sample.protocol !== DIRECT_PROTOCOL || sample.snapshotDigest === null || sample.caseCatalog === null) continue;
    const known = snapshots.get(sample.snapshotDigest);
    if (known === undefined) snapshots.set(sample.snapshotDigest, sample.caseCatalog);
    else if (!sameCatalog(known, sample.caseCatalog)) fail(`snapshot ${sample.snapshotDigest}: caseCatalog differs between samples`);
  }
  return snapshots;
}

function loadSamples(role: string, resultDir: string): LoadedSamples {
  if (!existsSync(resultDir) || !statSync(resultDir).isDirectory()) fail('result directory not found');
  const files = readdirSync(resultDir).filter((name) => name.endsWith('.json')).sort();
  if (files.length === 0) fail('result directory has no *.json samples');
  let liveCases: readonly CaseSpec[] | null = null;
  // Samples carry no run ID, so identical files are legitimate; operators save each sample exactly once.
  const samples = files.map((file): Sample => {
    const sample = asRecord(readJson(join(resultDir, file), file), file);
    if (sample.role !== role) fail(`${file}: belongs to a different role`);
    if (parseProtocol(sample, file) === DIRECT_PROTOCOL) return parseDirectSample(role, sample, file);
    liveCases ??= loadLiveCases(role, join(import.meta.dirname, role));
    return parseLegacySample(sample, liveCases, file);
  });
  return { liveCases, snapshots: collectSnapshots(samples), samples };
}

function turnPassed(record: TurnRecord): boolean {
  return record.scopePassed === true && record.checks !== undefined && record.checks.length > 0
    && record.checks.every(({ passed }) => passed);
}

/** Counts only turns that passed at their own checkpoint and later failed on rerun. */
function regressed(sample: Sample): boolean {
  const passedTurns = new Set(sample.turns.filter(turnPassed).map(({ turn }) => turn));
  return sample.turns.slice(1).some(({ turn, scopePassed, checks }) =>
    scopePassed === true && (checks ?? []).some((check) => check.turn < turn && passedTurns.has(check.turn) && !check.passed));
}

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function countBy(values: readonly (string | undefined)[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const value of values) if (value !== undefined) counts[value] = (counts[value] ?? 0) + 1;
  return counts;
}

function lastTurnTokens(sample: Sample): SuccessTokens {
  const last = sample.turns.at(-1);
  return { input: last?.childInputTokens ?? null, output: last?.childOutputTokens ?? null };
}

/** Per-turn fields sum to a sample total only when every turn reports them; a gap is unknown, never 0. */
function sumTurns({ turns }: Sample, field: 'childReads' | 'durationMs'): number | null {
  let total = 0;
  for (const turn of turns) {
    const value = turn[field];
    if (value === undefined) return null;
    total += value;
  }
  return total;
}

function knownSums(samples: readonly Sample[], field: 'childReads' | 'durationMs'): number[] {
  return samples.map((sample) => sumTurns(sample, field)).filter((sum): sum is number => sum !== null);
}

function summarizeCase(spec: CaseSpec, samples: readonly Sample[]): CaseSummary {
  const valid = samples.filter(({ verdict }) => verdict !== 'invalid');
  const passed = valid.filter(({ verdict }) => verdict === 'pass');
  const failed = valid.filter(({ verdict }) => verdict === 'fail');
  const invalid = samples.filter(({ verdict }) => verdict === 'invalid');
  const knownReads = knownSums(passed, 'childReads');
  const knownDispatch = knownSums(passed, 'durationMs');
  return {
    case: spec.name,
    ...(spec.group ? { group: spec.group } : {}),
    valid: valid.length,
    pass: passed.length,
    fail: failed.length,
    invalid: invalid.length,
    failCategories: countBy(failed.map(({ category }) => category)),
    invalidCategories: countBy(invalid.map(({ category }) => category)),
    firstTurnPass: valid.filter(({ turns }) => turns[0] !== undefined && turnPassed(turns[0])).length,
    laterTurnRegression: spec.turnCount > 1 ? valid.filter(regressed).length : null,
    successMedianDurationMs: median(passed.map(({ totalDurationMs }) => totalDurationMs)),
    successMedianDispatchMs: median(knownDispatch),
    successDispatchKnown: knownDispatch.length,
    successMedianReads: median(knownReads),
    successReadsKnown: knownReads.length,
    successTokens: passed.map(lastTurnTokens),
  };
}

function incompleteReasons(summaries: readonly CaseSummary[]): readonly string[] {
  const reasons = summaries.filter(({ valid }) => valid === 0).map(({ case: name }) => `no valid samples: ${name}`);
  const counts = new Set(summaries.map(({ valid }) => valid));
  if (counts.size > 1) reasons.push('valid sample counts differ across cases');
  return reasons;
}

function passRate({ pass, valid }: CaseSummary): number {
  return pass / valid;
}

function mean(values: readonly number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function groupScores(summaries: readonly CaseSummary[]): Record<CaseGroup, number> {
  const scoreOf = (group: CaseGroup): number => mean(summaries.filter((item) => item.group === group).map(passRate));
  return { review: scoreOf('review'), release: scoreOf('release'), diagnosis: scoreOf('diagnosis') };
}

function scoreFor(role: string, summaries: readonly CaseSummary[]): Pick<GroupSummary, 'score' | 'groupScores'> {
  if (role !== GENERAL_ASSISTANT) return { score: mean(summaries.map(passRate)), groupScores: null };
  const scores = groupScores(summaries);
  const score = (Object.keys(GROUP_WEIGHTS) as CaseGroup[])
    .reduce((sum, group) => sum + GROUP_WEIGHTS[group] * scores[group], 0);
  return { score, groupScores: scores };
}

function summarizeGroup(
  role: string, cases: readonly CaseSpec[], identity: GroupIdentity, candidateRef: string, samples: readonly Sample[],
): GroupSummary {
  const summaries = cases.map((spec) => summarizeCase(spec, samples.filter(({ caseName }) => caseName === spec.name)));
  const reasons = incompleteReasons(summaries);
  const complete = reasons.length === 0;
  return {
    ...identity,
    candidateRef,
    status: complete ? 'complete' : 'incomplete',
    incompleteReasons: reasons,
    repeats: complete ? summaries[0].valid : null,
    ...(complete ? scoreFor(role, summaries) : { score: null, groupScores: null }),
    cases: summaries,
  };
}

/** Null when the sample cannot be tied to one candidate under one comparable setup. */
function identityOf(sample: Sample): GroupIdentity | null {
  if (sample.candidateRef === null) return null;
  if (sample.protocol === LEGACY_PROTOCOL) {
    return sample.dispatcherRef === null
      ? null
      : { protocol: LEGACY_PROTOCOL, snapshotDigest: null, dispatcherRef: sample.dispatcherRef };
  }
  return sample.snapshotDigest === null ? null : { protocol: DIRECT_PROTOCOL, snapshotDigest: sample.snapshotDigest };
}

/** The setup a board is comparable within: dispatcher for legacy runs, snapshot for direct runs. */
function setupKey(identity: GroupIdentity): string {
  return identity.protocol === LEGACY_PROTOCOL ? identity.dispatcherRef : identity.snapshotDigest;
}

function compareIdentity(a: GroupIdentity, b: GroupIdentity): number {
  return PROTOCOL_ORDER.indexOf(a.protocol) - PROTOCOL_ORDER.indexOf(b.protocol) || setupKey(a).localeCompare(setupKey(b));
}

function catalogFor(identity: GroupIdentity, loaded: LoadedSamples): readonly CaseSpec[] {
  const catalog = identity.protocol === LEGACY_PROTOCOL ? loaded.liveCases : loaded.snapshots.get(identity.snapshotDigest);
  if (!catalog) fail(`${identity.protocol} group: case catalog unavailable`);
  return catalog;
}

interface Bucket {
  readonly identity: GroupIdentity;
  readonly candidateRef: string;
  readonly samples: Sample[];
}

function bucketSamples(samples: readonly Sample[]): { buckets: readonly Bucket[]; unattributed: readonly Sample[] } {
  const buckets = new Map<string, Bucket>();
  const unattributed: Sample[] = [];
  for (const sample of samples) {
    const identity = identityOf(sample);
    if (identity === null || sample.candidateRef === null) {
      unattributed.push(sample);
      continue;
    }
    const key = JSON.stringify([identity.protocol, setupKey(identity), sample.candidateRef]);
    const bucket = buckets.get(key) ?? { identity, candidateRef: sample.candidateRef, samples: [] };
    bucket.samples.push(sample);
    buckets.set(key, bucket);
  }
  const sorted = [...buckets.values()]
    .sort((a, b) => compareIdentity(a.identity, b.identity) || a.candidateRef.localeCompare(b.candidateRef));
  return { buckets: sorted, unattributed };
}

function liveCaseList(cases: readonly CaseSpec[]): readonly object[] {
  return cases.map(({ name, group }) => (group ? { case: name, group } : { case: name }));
}

function catalogCaseList(cases: readonly CaseSpec[]): readonly object[] {
  return cases.map(({ name, turnCount, group }) => (group ? { case: name, turnCount, group } : { case: name, turnCount }));
}

/** Unattributed invalid samples are reported per protocol and snapshot, never folded into any group or board. */
function unattributedInvalid(samples: readonly Sample[]): readonly object[] {
  const tallies = new Map<string, { protocol: Protocol; snapshotDigest: string | null; case: string; categories: string[] }>();
  for (const sample of samples) {
    const snapshotDigest = sample.protocol === DIRECT_PROTOCOL ? sample.snapshotDigest : null;
    const key = JSON.stringify([sample.protocol, snapshotDigest, sample.caseName]);
    const tally = tallies.get(key) ?? { protocol: sample.protocol, snapshotDigest, case: sample.caseName, categories: [] };
    if (sample.category !== undefined) tally.categories.push(sample.category);
    tallies.set(key, tally);
  }
  return [...tallies.values()]
    .sort((a, b) => PROTOCOL_ORDER.indexOf(a.protocol) - PROTOCOL_ORDER.indexOf(b.protocol)
      || (a.snapshotDigest ?? '').localeCompare(b.snapshotDigest ?? '') || a.case.localeCompare(b.case))
    .map(({ categories, ...where }) => ({ ...where, count: categories.length, categories: countBy(categories) }));
}

function summarize(role: string, loaded: LoadedSamples): object {
  const { buckets, unattributed } = bucketSamples(loaded.samples);
  const groups = buckets.map((bucket) =>
    summarizeGroup(role, catalogFor(bucket.identity, loaded), bucket.identity, bucket.candidateRef, bucket.samples));
  return {
    role,
    ...(loaded.liveCases ? { cases: liveCaseList(loaded.liveCases) } : {}),
    snapshots: [...loaded.snapshots.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([snapshotDigest, cases]) => ({ protocol: DIRECT_PROTOCOL, snapshotDigest, cases: catalogCaseList(cases) })),
    ...(role === GENERAL_ASSISTANT ? { groupWeights: GROUP_WEIGHTS } : {}),
    scoreScale: SCORE_SCALE,
    rankings: rankBoards(groups),
    groups,
    unattributedInvalid: unattributedInvalid(unattributed),
  };
}

/** Boards never mix protocols, dispatchers, snapshots or repeat counts; only complete groups carry a comparable score. */
function rankBoards(groups: readonly GroupSummary[]): readonly RankingBoard[] {
  const boards = new Map<string, { identity: GroupIdentity; repeats: number; groups: GroupSummary[] }>();
  for (const group of groups) {
    if (group.status !== 'complete' || group.repeats === null || group.score === null) continue;
    const identity = identityFields(group);
    const key = JSON.stringify([identity.protocol, setupKey(identity), group.repeats]);
    const board = boards.get(key) ?? { identity, repeats: group.repeats, groups: [] };
    board.groups.push(group);
    boards.set(key, board);
  }
  return [...boards.values()]
    .sort((a, b) => compareIdentity(a.identity, b.identity) || a.repeats - b.repeats)
    .map(({ identity, repeats, groups: members }) => ({
      ...identity, repeats, scoreScale: SCORE_SCALE, entries: rankEntries(members),
    }));
}

function identityFields(group: GroupSummary): GroupIdentity {
  return group.protocol === LEGACY_PROTOCOL
    ? { protocol: LEGACY_PROTOCOL, snapshotDigest: null, dispatcherRef: group.dispatcherRef }
    : { protocol: DIRECT_PROTOCOL, snapshotDigest: group.snapshotDigest };
}

/** Standard competition ranking: tied scores share a rank and the next rank skips (1, 1, 3). */
function rankEntries(groups: readonly GroupSummary[]): readonly RankingEntry[] {
  const sorted = groups
    .map(({ candidateRef, score }) => ({ candidateRef, score: score as number }))
    .sort((a, b) => b.score - a.score || a.candidateRef.localeCompare(b.candidateRef));
  const entries: RankingEntry[] = [];
  sorted.forEach((entry, index) => {
    const previous = entries[index - 1];
    const tied = previous !== undefined && Math.abs(previous.score - entry.score) < SCORE_EPSILON;
    entries.push({ rank: tied ? previous.rank : index + 1, ...entry, tied: false });
  });
  return entries.map((entry) => ({
    ...entry, tied: entries.some((other) => other !== entry && other.rank === entry.rank),
  }));
}

function main(argv: readonly string[]): number {
  if (argv.length !== 2) usage();
  const [role, resultDir] = argv;
  if (!ROLE_PATTERN.test(role)) usage();
  try {
    const roleDir = join(import.meta.dirname, role);
    if (!existsSync(roleDir) || !statSync(roleDir).isDirectory()) fail(`unknown role: ${role}`);
    const loaded = loadSamples(role, resolve(resultDir));
    process.stdout.write(`${JSON.stringify(summarize(role, loaded), null, 2)}\n`);
    return 0;
  } catch (error: unknown) {
    const message = error instanceof InputError ? error.message : 'unexpected error while reading inputs';
    process.stderr.write(`summarize: ${message}\n`);
    return EXIT_INVALID_INPUT;
  }
}

process.exitCode = main(process.argv.slice(2));
