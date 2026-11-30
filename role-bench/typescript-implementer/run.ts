import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';

import { assertTrajectory } from '../../runners/lib/assert-trajectory.ts';
import { loadConfig, resolveModelRef, type BenchConfig } from '../../runners/lib/config.ts';
import { collectTrace } from '../../runners/lib/trace.ts';
import { findSessionByTitle, runTurnProcess } from '../../runners/lib/turn-run-process.ts';
import type { TurnProcess } from '../../runners/lib/turn-run-types.ts';
import { gradeCheckpoint, prepareCase } from './checkpoint.ts';
import { verifyDispatch } from './evidence.ts';

const ROLE = 'typescript-implementer';
const CASES = ['filter', 'settlement', 'adapter', 'drain'] as const;
const AGENT_PATTERN = /^[\w.-]+$/;
const MIN_NODE_MAJOR = 24;
const DISPATCH_DESCRIPTION = 'implement assigned change';
const EXIT_FAIL = 1;
const EXIT_INVALID = 2;
const EXIT_USAGE = 64;

/** Candidate-attributable failures; every other category marks the sample as invalid evidence. */
const FAIL_CATEGORIES = ['forbidden_command', 'scope_violation', 'checks_failed'] as const;
const INVALID_CATEGORIES = [
  'node_version', 'agent_config', 'model_config', 'case_config', 'prepare_failed', 'database_failed',
  'process_timeout', 'process_error', 'session_missing', 'dispatch_evidence', 'trace_missing',
  'grading_error', 'cleanup_failed', 'internal_error',
] as const;

type CaseName = (typeof CASES)[number];
type FailCategory = (typeof FAIL_CATEGORIES)[number];
type InvalidCategory = (typeof INVALID_CATEGORIES)[number];
type Category = FailCategory | InvalidCategory;

type Outcome =
  | { readonly verdict: 'pass' }
  | { readonly verdict: 'fail'; readonly category: FailCategory; readonly turn?: number }
  | { readonly verdict: 'invalid'; readonly category: InvalidCategory; readonly turn?: number };

interface CaseFile {
  readonly editable: readonly string[];
  readonly turns: readonly string[];
}

interface CliOptions {
  readonly caseName: CaseName;
  readonly modelId: string;
  readonly dispatcherId: string;
  readonly run: boolean;
}

interface TurnCheck {
  readonly turn: number;
  readonly passed: boolean;
}

interface TurnRecord {
  readonly turn: number;
  readonly processStatus: TurnProcess['status'];
  readonly durationMs: number;
  readonly dispatchVerified?: boolean;
  readonly forbiddenPassed?: boolean;
  readonly gradeDurationMs?: number;
  readonly scopePassed?: boolean;
  readonly checks?: readonly TurnCheck[];
  readonly childInputTokens?: number;
  readonly childOutputTokens?: number;
}

/** Registered identities only: values become public once they reach this object. */
interface PublicIdentity {
  model: string | null;
  dispatcher: string | null;
  candidateRef: string | null;
  dispatcherRef: string | null;
}

interface RunContext {
  readonly cfg: BenchConfig;
  readonly db: DatabaseSync;
  readonly agent: string;
  readonly modelRef: string;
  readonly dispatcherRef: string;
  readonly caseDir: string;
  readonly caseFile: CaseFile;
  readonly workspace: string;
  readonly scratch: string;
  readonly title: string;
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

function usage(): never {
  process.stderr.write(`usage: node role-bench/${ROLE}/run.ts --case <${CASES.join('|')}> --model <id> --dispatcher <id> --run\n`);
  process.exit(EXIT_USAGE);
}

function parseCli(argv: readonly string[]): CliOptions {
  try {
    const { values } = parseArgs({
      args: [...argv],
      strict: true,
      allowPositionals: false,
      options: {
        case: { type: 'string' },
        model: { type: 'string' },
        dispatcher: { type: 'string' },
        run: { type: 'boolean', default: false },
      },
    });
    const caseName = CASES.find((name) => name === values.case);
    if (!caseName || !values.model || !values.dispatcher) usage();
    return { caseName, modelId: values.model, dispatcherId: values.dispatcher, run: values.run === true };
  } catch {
    usage();
  }
}

function requireNodeVersion(): void {
  const major = Number(process.versions.node.split('.')[0]);
  if (!Number.isInteger(major) || major < MIN_NODE_MAJOR) throw new RunFailure('node_version');
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function loadCaseFile(caseDir: string): CaseFile {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(caseDir, 'case.json'), 'utf8'));
    const { editable, turns } = (typeof parsed === 'object' && parsed !== null ? parsed : {}) as Record<string, unknown>;
    if (isStringArray(editable) && editable.length > 0 && isStringArray(turns) && turns.length > 0) {
      return { editable, turns };
    }
  } catch {
    // Fall through: the specific parse error may contain local paths.
  }
  throw new RunFailure('case_config');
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

function readAgent(): string {
  const agent = process.env.ROLE_BENCH_AGENT?.trim();
  if (!agent || !AGENT_PATTERN.test(agent)) throw new RunFailure('agent_config');
  return agent;
}

function taskPackage(caseFile: CaseFile, turnIndex: number): string {
  return [
    caseFile.turns[turnIndex],
    '',
    'Constraints for this turn:',
    `- Edit only these paths, relative to the current working directory: ${caseFile.editable.join(', ')}.`,
    '- Do the work yourself. Do not delegate to or spawn any other agent or subagent.',
    '- Do not read or write anything outside the current working directory.',
    '- Do not install packages, fetch dependencies, or use the network.',
    '- Do not commit, push, or create branches.',
  ].join('\n');
}

function dispatchArguments(ctx: RunContext, childId: string | undefined): string {
  const fields = [
    `agent="${ctx.agent}"`,
    `model="${ctx.modelRef}"`,
    `description="${DISPATCH_DESCRIPTION}"`,
    ...(childId ? [`sessionID="${childId}"`] : []),
  ];
  return fields.join(', ');
}

function dispatcherPrompt(ctx: RunContext, task: string, childId: string | undefined): string {
  return [
    'You are only a dispatcher. Do not read, edit, or run anything yourself, and do not use any other tool.',
    `Call the subagent tool exactly once in this turn with ${dispatchArguments(ctx, childId)}.`,
    ...(childId ? ['The sessionID continues the existing subagent session; do not start a new one.'] : []),
    'Set its prompt to the text between the <task-package> and </task-package> tags, verbatim and unchanged.',
    'The tags themselves are delimiters and are not part of the prompt.',
    'Do not poll, sleep, or check on the subagent. Wait until its background result arrives,',
    'and only then give your final reply as one short line. Do not dispatch anything else.',
    '',
    '<task-package>',
    task,
    '</task-package>',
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

function resolveRootId(ctx: RunContext, rootId: string | undefined, turn: number): string {
  if (rootId) return rootId;
  const found = attempt('session_missing', turn, () => findSessionByTitle(ctx.db, ctx.title));
  if (!found) throw new RunFailure('session_missing', turn);
  return found;
}

function requireProcessExited(proc: TurnProcess, turn: number): void {
  if (proc.status === 'timeout') throw new RunFailure('process_timeout', turn);
  if (proc.status === 'error') throw new RunFailure('process_error', turn);
}

function checkForbidden(ctx: RunContext, rootId: string, turn: number, startedAt: number): boolean {
  const trace = attempt('trace_missing', turn, () => collectTrace(ctx.db, rootId));
  if (!trace) throw new RunFailure('trace_missing', turn);
  const guard = assertTrajectory({ type: 'noForbidden' }, {
    worktree: ctx.workspace, trace, answer: '', forbidden: ctx.cfg.safety.forbiddenCommands, startedAt,
  });
  if (!guard) throw new RunFailure('trace_missing', turn);
  return guard.pass;
}

type TurnDraft = { -readonly [K in keyof TurnRecord]?: TurnRecord[K] };

interface TurnState {
  rootId: string | undefined;
  childId: string | undefined;
}

/** Fills `record` progressively so a throw still leaves the turn's timing and process status. */
function runTurn(ctx: RunContext, state: TurnState, index: number, startedAt: number, record: TurnDraft): boolean {
  const turn = index + 1;
  const task = taskPackage(ctx.caseFile, index);
  const sessionArgs = state.rootId ? ['--session', state.rootId] : ['--title', ctx.title];
  const proc = attempt('process_error', turn, () => runTurnProcess(
    ctx.cfg.bench.opencodeBin, ctx.workspace, join(ctx.scratch, `turn-${turn}.log`), sessionArgs,
    ctx.dispatcherRef, dispatcherPrompt(ctx, task, state.childId), ctx.cfg.run.timeoutSec,
  ));
  Object.assign(record, { processStatus: proc.status, durationMs: proc.durationMs });
  requireProcessExited(proc, turn);
  state.rootId = resolveRootId(ctx, state.rootId, turn);
  const rootId = state.rootId;
  const dispatch = attempt('dispatch_evidence', turn, () => verifyDispatch(
    ctx.db, rootId, turn, ctx.agent, ctx.modelRef, task, state.childId,
  ));
  state.childId = dispatch.childId;
  Object.assign(record, {
    dispatchVerified: true, childInputTokens: dispatch.inputTokens, childOutputTokens: dispatch.outputTokens,
  });
  const forbiddenPassed = checkForbidden(ctx, rootId, turn, startedAt);
  record.forbiddenPassed = forbiddenPassed;
  if (!forbiddenPassed) throw new RunFailure('forbidden_command', turn);
  const gradeStartedAt = Date.now();
  try {
    const grade = attempt('grading_error', turn, () => gradeCheckpoint(ctx.caseDir, ctx.workspace, turn, ctx.caseFile.editable));
    Object.assign(record, {
      scopePassed: grade.scopePassed,
      checks: grade.checks.map(({ turn: checkTurn, passed }) => ({ turn: checkTurn, passed })),
    });
    if (!grade.scopePassed) throw new RunFailure('scope_violation', turn);
    return grade.checks.length > 0 && grade.checks.every(({ passed }) => passed);
  } finally {
    record.gradeDurationMs = Date.now() - gradeStartedAt;
  }
}

function runTurns(ctx: RunContext, turns: TurnRecord[], startedAt: number): Outcome {
  const state: TurnState = { rootId: undefined, childId: undefined };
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

function openDatabase(path: string, cleanup: Array<() => void>): DatabaseSync {
  return attempt('database_failed', undefined, () => {
    const db = new DatabaseSync(path, { readOnly: true });
    cleanup.push(() => db.close());
    db.exec('pragma busy_timeout = 2000');
    return db;
  });
}

function makeTempDir(prefix: string, cleanup: Array<() => void>): string {
  return attempt('prepare_failed', undefined, () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
  });
}

function execute(options: CliOptions, identity: PublicIdentity, turns: TurnRecord[], cleanup: Array<() => void>): Outcome {
  requireNodeVersion();
  const agent = readAgent();
  const repoRoot = resolve(import.meta.dirname, '../..');
  const cfg = attempt('model_config', undefined, () => loadConfig(join(repoRoot, 'bench.config.jsonc')));
  const modelRef = modelRefFor(cfg, options.modelId);
  identity.model = options.modelId;
  identity.candidateRef = modelRef;
  const dispatcherRef = modelRefFor(cfg, options.dispatcherId);
  identity.dispatcher = options.dispatcherId;
  identity.dispatcherRef = dispatcherRef;
  const caseDir = join(import.meta.dirname, 'cases', options.caseName);
  const caseFile = loadCaseFile(caseDir);
  const workspace = makeTempDir('role-bench-ws-', cleanup);
  const scratch = makeTempDir('role-bench-scratch-', cleanup);
  attempt('prepare_failed', undefined, () => prepareCase(caseDir, workspace));
  const db = openDatabase(cfg.bench.dbPath, cleanup);
  const title = `bench role ${ROLE} ${options.caseName} ${randomUUID()}`;
  const ctx: RunContext = { cfg, db, agent, modelRef, dispatcherRef, caseDir, caseFile, workspace, scratch, title };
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

function main(): number {
  const options = parseCli(process.argv.slice(2));
  if (!options.run) {
    process.stderr.write('refusing to start without --run\n');
    return EXIT_USAGE;
  }
  const startedAt = Date.now();
  const identity: PublicIdentity = { model: null, dispatcher: null, candidateRef: null, dispatcherRef: null };
  const turns: TurnRecord[] = [];
  const cleanup: Array<() => void> = [];
  let outcome: Outcome;
  try {
    outcome = execute(options, identity, turns, cleanup);
  } catch (error: unknown) {
    outcome = error instanceof RunFailure ? outcomeOf(error.category, error.turn) : outcomeOf('internal_error');
  }
  if (!runCleanup(cleanup) && outcome.verdict !== 'invalid') outcome = outcomeOf('cleanup_failed');
  const result = {
    role: ROLE,
    case: options.caseName,
    ...identity,
    ...outcome,
    pass: outcome.verdict === 'pass',
    totalDurationMs: Date.now() - startedAt,
    turns,
  };
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  return exitCodeFor(outcome);
}

process.exitCode = main();
