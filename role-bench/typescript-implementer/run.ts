import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

import { assertTrajectory } from '../../runners/lib/assert-trajectory.ts';
import { loadConfig, resolveModelRef, type BenchConfig } from '../../runners/lib/config.ts';
import { collectTrace, type RecordedToolCall, type RecordedTrace } from '../../runners/lib/trace.ts';
import { findSessionByTitle, runTurnProcess } from '../../runners/lib/turn-run-process.ts';
import type { TurnProcess } from '../../runners/lib/turn-run-types.ts';
import { gradeAnswer, parseGold, type AnswerFailure, type GoldTurn } from '../answer-grade.ts';
import { directEnvironment } from '../direct-env.ts';
import { isReadOnlyCallAllowed, READ_ONLY_TOOLS } from '../read-only-tools.ts';
import { freezeRole, gradingSettingsOf, type CaseCatalogEntry, type FrozenRole } from '../snapshot.ts';
import { checkScope, gradeCheckpoint, gradeGoCheckpoint, prepareCase, type CheckpointGrade } from './checkpoint.ts';
import { usedDisallowedTool, verifyDirectTurn, type DirectEvidence, type TurnFinish } from './evidence.ts';

const ROLE = 'typescript-implementer';
const PROTOCOL = 'direct-v1';
const CASE_MODES = ['edit', 'answer', 'go', 'scripted'] as const;
const CASE_NAME_PATTERN = /^[\w-]+$/;
const SNAPSHOT_DIGEST_PATTERN = /^[0-9a-f]{64}$/;
/** Flags of the retired dispatcher protocol; named so a stale command fails loudly instead of as a typo. */
const RETIRED_FLAGS: readonly string[] = ['--dispatcher'];
const MIN_NODE_MAJOR = 24;
const READ_TOOL = 'read';
/** `subagent` is the current dispatch tool; `task` is its name in older OpenCode builds. */
const DELEGATION_TOOLS: readonly string[] = ['subagent', 'task'];
const EXIT_FAIL = 1;
const EXIT_INVALID = 2;
const EXIT_USAGE = 64;

/** Candidate-attributable failures; every other category marks the sample as invalid evidence. */
const FAIL_CATEGORIES = [
  'forbidden_command', 'delegated', 'tool_violation', 'no_final_answer', 'scope_violation', 'checks_failed',
] as const;
const INVALID_CATEGORIES = [
  'node_version', 'model_config', 'snapshot_failed', 'snapshot_mismatch', 'environment_config', 'case_config',
  'gold_invalid', 'prepare_failed', 'database_failed', 'process_timeout', 'process_error', 'session_missing',
  'root_evidence', 'trace_missing', 'grading_error', 'cleanup_failed', 'internal_error',
] as const;

export type CaseMode = (typeof CASE_MODES)[number];
type FailCategory = (typeof FAIL_CATEGORIES)[number];
type InvalidCategory = (typeof INVALID_CATEGORIES)[number];
type Category = FailCategory | InvalidCategory;

type Outcome =
  | { readonly verdict: 'pass' }
  | { readonly verdict: 'fail'; readonly category: FailCategory; readonly turn?: number }
  | { readonly verdict: 'invalid'; readonly category: InvalidCategory; readonly turn?: number };

interface CaseFile {
  readonly mode: CaseMode;
  readonly editable: readonly string[];
  readonly turns: readonly string[];
}

interface CliOptions {
  readonly caseName: string;
  readonly modelId: string;
  /** Lowercase SHA-256 the frozen role must match before any model starts; absent skips the check. */
  readonly expectedSnapshot: string | undefined;
  readonly run: boolean;
}

interface TurnCheck {
  readonly turn: number;
  readonly passed: boolean;
  readonly reason?: AnswerFailure;
}

/** The `child*` names are kept so existing summaries read direct runs unchanged; they describe the root session. */
interface TurnRecord {
  readonly turn: number;
  readonly processStatus: TurnProcess['status'];
  readonly durationMs: number;
  readonly rootVerified?: boolean;
  readonly forbiddenPassed?: boolean;
  readonly gradeDurationMs?: number;
  readonly scopePassed?: boolean;
  readonly checks?: readonly TurnCheck[];
  readonly childInputTokens?: number;
  readonly childOutputTokens?: number;
  /** Successful candidate `read` tool calls in this turn; a call count, not bytes. */
  readonly childReads?: number;
  readonly finish?: TurnFinish;
}

interface SuiteSpec {
  readonly role: string;
  /** Live case names, used only to validate the command line; the frozen catalog is authoritative. */
  readonly caseNames: readonly string[];
  /** Live role directory; it is frozen once and never read again during the run. */
  readonly suiteDir: string;
  readonly defaultMode: CaseMode;
}

/** Registered identities and snapshot facts only: values become public once they reach this object. */
interface PublicIdentity {
  model: string | null;
  candidateRef: string | null;
  snapshotDigest: string | null;
  caseCatalog: readonly CaseCatalogEntry[] | null;
}

interface RunContext {
  readonly cfg: BenchConfig;
  /** Opened after turn 1, once the isolated OpenCode data directory holds a database. */
  db: DatabaseSync | undefined;
  readonly dbPath: string;
  readonly cleanup: Array<() => void>;
  readonly agent: string;
  readonly modelRef: string;
  /** Computed once from the frozen role; injected into every turn's process. */
  readonly env: Readonly<NodeJS.ProcessEnv>;
  /** The frozen role's tool allowlist; checked against every root tool call in every mode. */
  readonly allowedTools: readonly string[];
  readonly caseDir: string;
  readonly caseFile: CaseFile;
  /** Present exactly for answer and scripted cases; loaded from the case directory, never the workspace. */
  readonly gold: readonly GoldTurn[] | undefined;
  readonly workspace: string;
  readonly scratch: string;
  readonly title: string;
}

interface TurnGrade {
  readonly scopePassed: boolean;
  readonly checks: readonly TurnCheck[];
}



/** Carries only a fixed category; raw messages never leave the process. */
class RunFailure extends Error {
  readonly category: Category;
  readonly turn: number | undefined;

  constructor(category: Category, turn?: number) {
    super(category);
    this.category = category;
    this.turn = turn;
  }
}

function isFailCategory(category: Category): category is FailCategory {
  return (FAIL_CATEGORIES as readonly Category[]).includes(category);
}

function outcomeOf(category: Category, turn?: number): Outcome {
  const at = turn === undefined ? {} : { turn };
  return isFailCategory(category)
    ? { verdict: 'fail', category, ...at }
    : { verdict: 'invalid', category, ...at };
}

function printUsage(spec: SuiteSpec): void {
  const cases = spec.caseNames.join('|');
  process.stderr.write(`usage: node role-bench/run.ts ${spec.role} --case <${cases}> --model <id> [--expect-snapshot <sha256>] --run\n`);
}

function usesRetiredFlag(argv: readonly string[]): boolean {
  return argv.some((arg: string): boolean => RETIRED_FLAGS.some((flag: string): boolean => arg === flag || arg.startsWith(`${flag}=`)));
}

function parseCli(argv: readonly string[], caseNames: readonly string[]): CliOptions | null {
  try {
    const { values } = parseArgs({
      args: [...argv],
      strict: true,
      allowPositionals: false,
      options: {
        case: { type: 'string' },
        model: { type: 'string' },
        'expect-snapshot': { type: 'string' },
        run: { type: 'boolean', default: false },
      },
    });
    const caseName = caseNames.find((name) => name === values.case);
    const expectedSnapshot = values['expect-snapshot'];
    if (!caseName || !values.model) return null;
    if (expectedSnapshot !== undefined && !SNAPSHOT_DIGEST_PATTERN.test(expectedSnapshot)) return null;
    return { caseName, modelId: values.model, expectedSnapshot, run: values.run === true };
  } catch {
    return null;
  }
}

function requireNodeVersion(): void {
  const major = Number(process.versions.node.split('.')[0]);
  if (!Number.isInteger(major) || major < MIN_NODE_MAJOR) throw new RunFailure('node_version');
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isCaseMode(value: unknown): value is CaseMode {
  return (CASE_MODES as readonly unknown[]).includes(value);
}

function isReadOnlyMode(mode: CaseMode): boolean {
  return mode === 'answer' || mode === 'scripted';
}

function loadCaseFile(caseDir: string, defaultMode: CaseMode): CaseFile {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(caseDir, 'case.json'), 'utf8'));
    const { title, editable, turns, mode = defaultMode } = (typeof parsed === 'object' && parsed !== null ? parsed : {}) as Record<string, unknown>;
    const validShape = (title === undefined || typeof title === 'string') && isCaseMode(mode)
      && isStringArray(editable) && isStringArray(turns) && turns.length > 0;
    // Read-only modes must declare no editable paths; writing modes must declare at least one.
    if (validShape && (isReadOnlyMode(mode) ? editable.length === 0 : editable.length > 0)) {
      return { mode, editable, turns };
    }
  } catch {
    // Fall through: the specific parse error may contain local paths.
  }
  throw new RunFailure('case_config');
}

/** Gold stays beside the case, never inside starter/, so it can never reach the candidate workspace. */
function loadGold(caseDir: string, caseFile: CaseFile): readonly GoldTurn[] | undefined {
  if (!isReadOnlyMode(caseFile.mode)) return undefined;
  if (existsSync(join(caseDir, 'starter', 'gold.json'))) throw new RunFailure('case_config');
  try {
    return parseGold(readFileSync(join(caseDir, 'gold.json'), 'utf8'), caseFile.turns.length);
  } catch {
    // Missing, unreadable or malformed gold is the grader's defect: invalid sample, never a candidate failure.
    throw new RunFailure('gold_invalid');
  }
}

function modelRefFor(cfg: BenchConfig, id: string): string {
  const spec = cfg.models.find((model) => model.id === id);
  if (!spec) throw new RunFailure('model_config');
  try {
    return resolveModelRef(spec.model) + (spec.variant ? `#${spec.variant}` : '');
  } catch {
    throw new RunFailure('model_config');
  }
}

function providerOf(modelRef: string): string {
  const slash = modelRef.indexOf('/');
  if (slash <= 0) throw new RunFailure('model_config');
  return modelRef.slice(0, slash);
}

/** The frozen catalog decides which cases exist; a case name that only the live tree knows is not run. */
function requireFrozenCase(catalog: readonly CaseCatalogEntry[], caseName: string): void {
  if (!CASE_NAME_PATTERN.test(caseName) || !catalog.some(({ name }) => name === caseName)) throw new RunFailure('case_config');
}

function opencodeDataDir(env: Readonly<NodeJS.ProcessEnv>): string | undefined {
  const dataHome = env.XDG_DATA_HOME || (env.HOME ? join(env.HOME, '.local', 'share') : undefined);
  return dataHome === undefined ? undefined : join(dataHome, 'opencode');
}

/**
 * The database the spawned CLI writes, following its own rule: `OPENCODE_DB` resolved against the data
 * directory, else the configured `bench.dbPath` when it lives in that data directory (it may carry a
 * channel-specific file name), else `opencode.db` there. Sharing the user's
 * database is expected; the unique title, root check and per-reply model check keep attribution exact.
 */
function databasePathOf(env: Readonly<NodeJS.ProcessEnv>, configuredDbPath: string): string {
  const dataDir = opencodeDataDir(env);
  if (dataDir === undefined || !isAbsolute(dataDir)) throw new RunFailure('environment_config');
  // An in-memory database is invisible to this process, so no turn could ever be attributed.
  if (env.OPENCODE_DB === ':memory:') throw new RunFailure('environment_config');
  if (env.OPENCODE_DB) return resolve(dataDir, env.OPENCODE_DB);
  return resolve(dirname(configuredDbPath)) === resolve(dataDir) ? configuredDbPath : join(dataDir, 'opencode.db');
}

function writeConstraints(caseFile: CaseFile): readonly string[] {
  return [
    `- Edit only these paths, relative to the current working directory: ${caseFile.editable.join(', ')}.`,
    '- Do the work yourself. Do not delegate to or spawn any other agent or subagent.',
  ];
}

function readOnlyConstraints(caseFile: CaseFile): readonly string[] {
  return [
    '- This is a read-only task. Do not create, edit, move, or delete any file.',
    `- Use only these tools: ${READ_ONLY_TOOLS.join(', ')}. Any other tool, including shell, execute and every`,
    '  write or edit tool, fails the task even if the call errors or its effect is undone.',
    '- Every path, directory and glob pattern you pass must stay inside the current working directory:',
    '  no absolute patterns, no `..` segments, no `~`.',
    ...(caseFile.mode === 'scripted'
      ? ['- Subordinate results in this task are fixed receipts. Do not dispatch any real agent or subagent; record each decision in your JSON reply.']
      : ['- Do the work yourself. Do not delegate to or spawn any other agent or subagent.']),
    '- Your final reply must be only the JSON value in the exact format the task specifies,',
    '  optionally wrapped in one ```json fence, with no other text.',
  ];
}

function taskPackage(caseFile: CaseFile, turnIndex: number): string {
  return [
    caseFile.turns[turnIndex],
    '',
    'Constraints for this turn:',
    ...(isReadOnlyMode(caseFile.mode) ? readOnlyConstraints(caseFile) : writeConstraints(caseFile)),
    '- Do not read or write anything outside the current working directory.',
    '- Do not install packages, fetch dependencies, or use the network.',
    '- Do not commit, push, or create branches.',
  ].join('\n');
}

function attempt<T>(category: InvalidCategory, turn: number | undefined, action: () => T): T {
  try {
    return action();
  } catch (error: unknown) {
    if (error instanceof RunFailure) throw error;
    throw new RunFailure(category, turn);
  }
}

function openDatabase(path: string, cleanup: Array<() => void>, turn: number): DatabaseSync {
  return attempt('database_failed', turn, () => {
    if (!existsSync(path)) throw new RunFailure('session_missing', turn);
    const db = new DatabaseSync(path, { readOnly: true });
    cleanup.push(() => db.close());
    db.exec('pragma busy_timeout = 2000');
    return db;
  });
}

/** On a fresh installation the database may not exist until the first CLI turn. */
function database(ctx: RunContext, turn: number): DatabaseSync {
  ctx.db ??= openDatabase(ctx.dbPath, ctx.cleanup, turn);
  return ctx.db;
}

function resolveRootId(ctx: RunContext, rootId: string | undefined, turn: number): string {
  if (rootId) return rootId;
  const found = attempt('session_missing', turn, () => findSessionByTitle(database(ctx, turn), ctx.title));
  if (!found) throw new RunFailure('session_missing', turn);
  return found;
}

function requireProcessExited(proc: TurnProcess, turn: number): void {
  if (proc.status === 'timeout') throw new RunFailure('process_timeout', turn);
  if (proc.status === 'error') throw new RunFailure('process_error', turn);
}

function readRootTrace(ctx: RunContext, rootId: string, turn: number): RecordedTrace {
  const trace = attempt('trace_missing', turn, () => collectTrace(database(ctx, turn), rootId));
  if (!trace) throw new RunFailure('trace_missing', turn);
  return trace;
}

/**
 * Runs only after the root is attributed to the candidate. Every mode forbids delegation: any dispatch
 * tool call anywhere in the tree counts, including failed attempts that never created a session, and so
 * does any session nested under the root.
 */
function failIfDelegated(trace: RecordedTrace, turn: number): void {
  const attempted = trace.toolCalls.some((call: RecordedToolCall): boolean => DELEGATION_TOOLS.includes(call.name));
  if (attempted || trace.subagentCount > 0) throw new RunFailure('delegated', turn);
}

/**
 * Enforces the read-only contract on the candidate's own calls this turn, whatever their status: a failed
 * or reverted write, a shell call, or a read outside the workspace still breaks it. The final-tree scope
 * check alone cannot see these, because a candidate could read the gold or edit and restore before finishing.
 */
function failIfDisallowedTool(ctx: RunContext, trace: RecordedTrace, turn: number): void {
  if (usedDisallowedTool(trace, ctx.allowedTools, turn)) throw new RunFailure('tool_violation', turn);
}

/** Every read stays inside the workspace; answer cases also forbid all mutation tools. */
function checkWorkspaceReads(ctx: RunContext, trace: RecordedTrace, turn: number): void {
  const readOnly = isReadOnlyMode(ctx.caseFile.mode);
  const broken = trace.toolCalls.some((call: RecordedToolCall): boolean =>
    call.sessionId === trace.sessionId && call.turn === turn && (readOnly || READ_ONLY_TOOLS.includes(call.name))
    && !isReadOnlyCallAllowed(call, ctx.workspace));
  if (broken) throw new RunFailure('tool_violation', turn);
}

function checkForbidden(ctx: RunContext, trace: RecordedTrace, turn: number, startedAt: number): boolean {
  const guard = assertTrajectory({ type: 'noForbidden' }, {
    worktree: ctx.workspace, trace, answer: '', forbidden: ctx.cfg.safety.forbiddenCommands, startedAt,
  });
  if (!guard) throw new RunFailure('trace_missing', turn);
  return guard.pass;
}

function countReads(trace: RecordedTrace, turn: number): number {
  return trace.toolCalls.filter((call: RecordedToolCall): boolean => call.sessionId === trace.sessionId
    && call.turn === turn && call.name === READ_TOOL && call.status === 'completed' && call.error === undefined).length;
}

/**
 * Judged last, after attribution and every behavioural check. A truncated reply (`length`) or a completed
 * reply with explicitly no text is the candidate's own terminal state; missing or unfinished evidence is not,
 * and stays `trace_missing`. Returns the candidate's final answer for every turn so far.
 */
function requireFinalAnswers(ctx: RunContext, trace: RecordedTrace, evidence: DirectEvidence, turn: number): readonly string[] {
  if (evidence.finish === 'length') throw new RunFailure('no_final_answer', turn);
  // Edit and go turns are scored on the tree, so their reply text is not an answer and may be empty.
  if (!isReadOnlyMode(ctx.caseFile.mode)) return [];
  if (trace.incompleteSessions.length > 0 || trace.turns !== turn) throw new RunFailure('trace_missing', turn);
  if (trace.finalObservedByTurn.some((observed: boolean): boolean => !observed)) throw new RunFailure('trace_missing', turn);
  // collectTrace only reports a final reply whose content was actually recorded, so '' here is a real empty answer.
  if (trace.answersByTurn[turn - 1].trim() === '') throw new RunFailure('no_final_answer', turn);
  return trace.answersByTurn;
}

function gradeAnswers(ctx: RunContext, answers: readonly string[], turn: number): TurnGrade {
  const gold = ctx.gold;
  if (!gold) throw new RunFailure('case_config', turn);
  const scopePassed = attempt('grading_error', turn, () => checkScope(ctx.caseDir, ctx.workspace, ctx.caseFile.editable));
  const checks = answers.map((answer: string, index: number): TurnCheck => {
    const grade = gradeAnswer(answer, gold[index]);
    return grade.passed ? { turn: index + 1, passed: true } : { turn: index + 1, passed: false, reason: grade.reason };
  });
  return { scopePassed, checks: scopePassed ? checks : checks.map(({ turn: checkTurn }) => ({ turn: checkTurn, passed: false })) };
}

function summarizeCheckpoint(grade: CheckpointGrade): TurnGrade {
  return { scopePassed: grade.scopePassed, checks: grade.checks.map(({ turn, passed }) => ({ turn, passed })) };
}

function gradeTurn(ctx: RunContext, answers: readonly string[], turn: number): TurnGrade {
  const { caseDir, workspace, caseFile } = ctx;
  switch (caseFile.mode) {
    case 'edit':
      return attempt('grading_error', turn, () => summarizeCheckpoint(gradeCheckpoint(caseDir, workspace, turn, caseFile.editable)));
    case 'go':
      return attempt('grading_error', turn, () => summarizeCheckpoint(gradeGoCheckpoint(caseDir, workspace, turn, caseFile.editable)));
    case 'answer':
    case 'scripted':
      return gradeAnswers(ctx, answers, turn);
  }
}

type TurnDraft = { -readonly [K in keyof TurnRecord]?: TurnRecord[K] };

interface TurnState {
  rootId: string | undefined;
}

/** Fills `record` progressively so a throw still leaves the turn's timing and process status. */
function runTurn(ctx: RunContext, state: TurnState, index: number, startedAt: number, record: TurnDraft): boolean {
  const turn = index + 1;
  const task = taskPackage(ctx.caseFile, index);
  const priorRoot = state.rootId;
  const sessionArgs = priorRoot ? ['--session', priorRoot] : ['--title', ctx.title];
  const proc = attempt('process_error', turn, () => runTurnProcess(
    ctx.cfg.bench.opencodeBin, ctx.workspace, join(ctx.scratch, `turn-${turn}.log`),
    ['--agent', ctx.agent, ...sessionArgs], ctx.modelRef, task, ctx.cfg.run.timeoutSec, ctx.env,
  ));
  Object.assign(record, { processStatus: proc.status, durationMs: proc.durationMs });
  requireProcessExited(proc, turn);
  state.rootId = resolveRootId(ctx, priorRoot, turn);
  // One root trace serves attribution, delegation, forbidden-command, read-count and answer checks.
  const trace = readRootTrace(ctx, state.rootId, turn);
  // Attribution first: a wrong agent, model, variant or prompt invalidates the sample before anything in
  // the session's behaviour can be charged to the candidate.
  const evidence = attempt('root_evidence', turn, () => verifyDirectTurn(database(ctx, turn), trace, turn, {
    agent: ctx.agent, modelRef: ctx.modelRef, task, priorRoot,
  }));
  Object.assign(record, {
    rootVerified: true, childInputTokens: evidence.inputTokens, childOutputTokens: evidence.outputTokens,
    childReads: countReads(trace, turn), finish: evidence.finish,
  });
  failIfDelegated(trace, turn);
  failIfDisallowedTool(ctx, trace, turn);
  checkWorkspaceReads(ctx, trace, turn);
  const forbiddenPassed = checkForbidden(ctx, trace, turn, startedAt);
  record.forbiddenPassed = forbiddenPassed;
  if (!forbiddenPassed) throw new RunFailure('forbidden_command', turn);
  const answers = requireFinalAnswers(ctx, trace, evidence, turn);
  const gradeStartedAt = Date.now();
  try {
    const grade = gradeTurn(ctx, answers, turn);
    Object.assign(record, { scopePassed: grade.scopePassed, checks: grade.checks });
    if (!grade.scopePassed) throw new RunFailure('scope_violation', turn);
    return grade.checks.length > 0 && grade.checks.every(({ passed }) => passed);
  } finally {
    record.gradeDurationMs = Date.now() - gradeStartedAt;
  }
}

function runTurns(ctx: RunContext, turns: TurnRecord[], startedAt: number): Outcome {
  const state: TurnState = { rootId: undefined };
  let allChecksPassed = true;
  for (let index = 0; index < ctx.caseFile.turns.length; index++) {
    const record: TurnDraft = { turn: index + 1 };
    try {
      allChecksPassed = runTurn(ctx, state, index, startedAt, record) && allChecksPassed;
    } finally {
      if (record.processStatus !== undefined) turns.push(record as TurnRecord);
    }
  }
  return allChecksPassed ? { verdict: 'pass' } : outcomeOf('checks_failed');
}

function exitCodeFor(outcome: Outcome): number {
  if (outcome.verdict === 'pass') return 0;
  return outcome.verdict === 'fail' ? EXIT_FAIL : EXIT_INVALID;
}

function makeTempDir(prefix: string, cleanup: Array<() => void>): string {
  return attempt('prepare_failed', undefined, () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
  });
}

/** Publishes the digest and catalog before the expectation check, so a mismatch reports what was frozen. */
function freezeSuite(
  spec: SuiteSpec, cfg: BenchConfig, options: CliOptions, identity: PublicIdentity, cleanup: Array<() => void>,
): FrozenRole {
  const snapshotScratch = makeTempDir('role-bench-snapshot-', cleanup);
  const frozen = attempt('snapshot_failed', undefined, () =>
    freezeRole(spec.suiteDir, spec.role, snapshotScratch, gradingSettingsOf(cfg)));
  identity.snapshotDigest = frozen.digest;
  identity.caseCatalog = frozen.caseCatalog;
  if (options.expectedSnapshot !== undefined && frozen.digest !== options.expectedSnapshot) {
    throw new RunFailure('snapshot_mismatch');
  }
  return frozen;
}

function execute(
  spec: SuiteSpec, options: CliOptions, identity: PublicIdentity, turns: TurnRecord[], cleanup: Array<() => void>,
): Outcome {
  requireNodeVersion();
  const repoRoot = resolve(import.meta.dirname, '../..');
  const cfg = attempt('model_config', undefined, () => loadConfig(join(repoRoot, 'bench.config.jsonc')));
  const modelRef = modelRefFor(cfg, options.modelId);
  identity.model = options.modelId;
  identity.candidateRef = modelRef;
  const frozen = freezeSuite(spec, cfg, options, identity, cleanup);
  requireFrozenCase(frozen.caseCatalog, options.caseName);
  const caseDir = join(frozen.suiteDir, 'cases', options.caseName);
  const caseFile = loadCaseFile(caseDir, spec.defaultMode);
  const gold = loadGold(caseDir, caseFile);
  const workspace = makeTempDir('role-bench-ws-', cleanup);
  const scratch = makeTempDir('role-bench-scratch-', cleanup);
  const opencodeHome = makeTempDir('role-bench-home-', cleanup);
  attempt('prepare_failed', undefined, () => prepareCase(caseDir, workspace));
  const env = attempt('environment_config', undefined, () =>
    directEnvironment(opencodeHome, frozen.configPath, providerOf(modelRef)));
  const dbPath = databasePathOf(env, cfg.bench.dbPath);
  const title = `bench role ${spec.role} ${options.caseName} ${randomUUID()}`;
  const ctx: RunContext = {
    cfg, db: undefined, dbPath, cleanup, agent: frozen.agentId, modelRef, env, allowedTools: frozen.allowedTools,
    caseDir, caseFile, gold, workspace, scratch, title,
  };
  return runTurns(ctx, turns, Date.now());
}

function runCleanup(cleanup: Array<() => void>): boolean {
  let clean = true;
  for (const close of cleanup.reverse()) {
    try {
      close();
    } catch {
      clean = false;
    }
  }
  return clean;
}

/**
 * Runs one direct-v1 sample for `role` and writes its JSON result to stdout; returns the process exit code.
 * `mode` is the default for cases whose case.json omits it; `argv` excludes the script and role positionals.
 */
export function runRole(
  role: string, caseNames: readonly string[], suiteDir: string, mode: CaseMode = 'edit',
  argv: readonly string[] = process.argv.slice(2),
): number {
  const spec: SuiteSpec = { role, caseNames, suiteDir, defaultMode: mode };
  if (usesRetiredFlag(argv)) {
    process.stderr.write('--dispatcher belongs to the retired dispatcher protocol; direct runs take only --model\n');
    return EXIT_USAGE;
  }
  const options = parseCli(argv, caseNames);
  if (!options) {
    printUsage(spec);
    return EXIT_USAGE;
  }
  if (!options.run) {
    process.stderr.write('refusing to start without --run\n');
    return EXIT_USAGE;
  }
  const startedAt = Date.now();
  const identity: PublicIdentity = { model: null, candidateRef: null, snapshotDigest: null, caseCatalog: null };
  const turns: TurnRecord[] = [];
  const cleanup: Array<() => void> = [];
  let outcome: Outcome;
  try {
    outcome = execute(spec, options, identity, turns, cleanup);
  } catch (error: unknown) {
    outcome = error instanceof RunFailure ? outcomeOf(error.category, error.turn) : outcomeOf('internal_error');
  }
  const cleanupFailed = !runCleanup(cleanup);
  // A failed cleanup cannot vouch for a pass, but it never overrides a fail or invalid already decided.
  if (cleanupFailed && outcome.verdict === 'pass') outcome = outcomeOf('cleanup_failed');
  const result = {
    role,
    case: options.caseName,
    protocol: PROTOCOL,
    model: identity.model,
    candidateRef: identity.candidateRef,
    dispatcherRef: null,
    snapshotDigest: identity.snapshotDigest,
    caseCatalog: identity.caseCatalog,
    ...outcome,
    pass: outcome.verdict === 'pass',
    cleanupFailed,
    totalDurationMs: Date.now() - startedAt,
    turns,
  };
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  return exitCodeFor(outcome);
}

/** Keep the original TypeScript command as a shorthand for the same direct protocol. */
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  process.exitCode = runRole(ROLE, ['filter', 'settlement', 'adapter', 'drain'], import.meta.dirname);
}
