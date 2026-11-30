import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROLE_PATTERN = /^[\w-]+$/;
const CATEGORY_PATTERN = /^[a-z_]+$/;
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

interface Sample {
  readonly caseName: string;
  readonly candidateRef: string | null;
  readonly dispatcherRef: string | null;
  readonly verdict: Verdict;
  readonly category: string | undefined;
  readonly totalDurationMs: number;
  readonly turns: readonly TurnRecord[];
}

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

interface GroupSummary {
  readonly candidateRef: string;
  readonly dispatcherRef: string;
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

interface RankingBoard {
  readonly dispatcherRef: string;
  readonly repeats: number;
  readonly scoreScale: typeof SCORE_SCALE;
  readonly entries: readonly RankingEntry[];
}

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

function loadCases(role: string, roleDir: string): readonly CaseSpec[] {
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

function parseSample(role: string, cases: readonly CaseSpec[], file: string, value: unknown): Sample {
  const sample = asRecord(value, file);
  if (sample.role !== role) fail(`${file}: belongs to a different role`);
  const spec = cases.find(({ name }) => name === sample.case);
  if (!spec) fail(`${file}: case is not in this role's case list`);
  const { verdict, category } = parseVerdict(sample, file);
  const candidateRef = nullableRef(sample.candidateRef, `${file}.candidateRef`);
  const dispatcherRef = nullableRef(sample.dispatcherRef, `${file}.dispatcherRef`);
  if (verdict !== 'invalid' && (candidateRef === null || dispatcherRef === null)) fail(`${file}: graded sample lacks refs`);
  const totalDurationMs = optionalCount(sample.totalDurationMs, `${file}.totalDurationMs`);
  if (totalDurationMs === undefined) fail(`${file}.totalDurationMs: missing`);
  if (!Array.isArray(sample.turns)) fail(`${file}.turns: expected an array`);
  const turns = sample.turns.map((turn: unknown, index) => parseTurn(turn, `${file}.turns[${index}]`));
  if (turns.length > spec.turnCount || turns.some(({ turn }, index) => turn !== index + 1)) {
    fail(`${file}.turns: out of order or more turns than the case defines`);
  }
  if (verdict === 'pass' && (turns.length !== spec.turnCount || !turns.every(turnPassed))) {
    fail(`${file}: passing sample has an incomplete or failing turn`);
  }
  return { caseName: spec.name, candidateRef, dispatcherRef, verdict, category, totalDurationMs, turns };
}

function loadSamples(role: string, cases: readonly CaseSpec[], resultDir: string): readonly Sample[] {
  if (!existsSync(resultDir) || !statSync(resultDir).isDirectory()) fail('result directory not found');
  const files = readdirSync(resultDir).filter((name) => name.endsWith('.json')).sort();
  if (files.length === 0) fail('result directory has no *.json samples');
  // Samples carry no run ID, so identical files are legitimate; operators save each sample exactly once.
  return files.map((file) => parseSample(role, cases, file, readJson(join(resultDir, file), file)));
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
  role: string, cases: readonly CaseSpec[], candidateRef: string, dispatcherRef: string, samples: readonly Sample[],
): GroupSummary {
  const summaries = cases.map((spec) => summarizeCase(spec, samples.filter(({ caseName }) => caseName === spec.name)));
  const reasons = incompleteReasons(summaries);
  const complete = reasons.length === 0;
  return {
    candidateRef,
    dispatcherRef,
    status: complete ? 'complete' : 'incomplete',
    incompleteReasons: reasons,
    repeats: complete ? summaries[0].valid : null,
    ...(complete ? scoreFor(role, summaries) : { score: null, groupScores: null }),
    cases: summaries,
  };
}

function summarize(role: string, cases: readonly CaseSpec[], samples: readonly Sample[]): object {
  const buckets = new Map<string, { candidateRef: string; dispatcherRef: string; samples: Sample[] }>();
  const unattributed: Sample[] = [];
  for (const sample of samples) {
    const { candidateRef, dispatcherRef } = sample;
    if (candidateRef === null || dispatcherRef === null) {
      unattributed.push(sample);
      continue;
    }
    const key = JSON.stringify([candidateRef, dispatcherRef]);
    const bucket = buckets.get(key) ?? { candidateRef, dispatcherRef, samples: [] };
    bucket.samples.push(sample);
    buckets.set(key, bucket);
  }
  const groups = [...buckets.values()]
    .sort((a, b) => a.dispatcherRef.localeCompare(b.dispatcherRef) || a.candidateRef.localeCompare(b.candidateRef))
    .map((bucket) => summarizeGroup(role, cases, bucket.candidateRef, bucket.dispatcherRef, bucket.samples));
  return {
    role,
    cases: cases.map(({ name, group }) => (group ? { case: name, group } : { case: name })),
    ...(role === GENERAL_ASSISTANT ? { groupWeights: GROUP_WEIGHTS } : {}),
    scoreScale: SCORE_SCALE,
    rankings: rankBoards(groups),
    groups,
    unattributedInvalid: cases.map(({ name }) => {
      const matching = unattributed.filter(({ caseName }) => caseName === name);
      return { case: name, count: matching.length, categories: countBy(matching.map(({ category }) => category)) };
    }).filter(({ count }) => count > 0),
  };
}

/** Boards never mix dispatchers or repeat counts; only complete groups carry a comparable score. */
function rankBoards(groups: readonly GroupSummary[]): readonly RankingBoard[] {
  const boards = new Map<string, { dispatcherRef: string; repeats: number; groups: GroupSummary[] }>();
  for (const group of groups) {
    if (group.status !== 'complete' || group.repeats === null || group.score === null) continue;
    const key = JSON.stringify([group.dispatcherRef, group.repeats]);
    const board = boards.get(key) ?? { dispatcherRef: group.dispatcherRef, repeats: group.repeats, groups: [] };
    board.groups.push(group);
    boards.set(key, board);
  }
  return [...boards.values()]
    .sort((a, b) => a.dispatcherRef.localeCompare(b.dispatcherRef) || a.repeats - b.repeats)
    .map(({ dispatcherRef, repeats, groups: members }) => ({
      dispatcherRef, repeats, scoreScale: SCORE_SCALE, entries: rankEntries(members),
    }));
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
    const cases = loadCases(role, roleDir);
    const samples = loadSamples(role, cases, resolve(resultDir));
    process.stdout.write(`${JSON.stringify(summarize(role, cases, samples), null, 2)}\n`);
    return 0;
  } catch (error: unknown) {
    const message = error instanceof InputError ? error.message : 'unexpected error while reading inputs';
    process.stderr.write(`summarize: ${message}\n`);
    return EXIT_INVALID_INPUT;
  }
}

process.exitCode = main(process.argv.slice(2));
