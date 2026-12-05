/**
 * Offline end-to-end check of the direct-v1 role runner: the real `role-bench/run.ts` entry runs against a
 * fake `opencode` placed first on PATH, with HOME and XDG dirs pointing at a throwaway tree. No model is
 * called and the real OpenCode database is never opened.
 * Run: node --test --test-concurrency=1 role-bench/checks/direct-run.test.ts
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';

const REPO_ROOT = join(import.meta.dirname, '..', '..');
const ENTRY = join(REPO_ROOT, 'role-bench', 'run.ts');
const ROLE = 'task-coordinator';
const CASE = 'low-stop';
/**
 * Two registered candidates on the built-in `openai` provider, so no custom provider config is needed. The
 * fake CLI still never contacts the network; it only checks that the provider would resolve.
 */
const MODEL_ID = 'openai/gpt-6.2-sol';
const MODEL_REF = 'openai/gpt-6.2-sol#high';
const OTHER_MODEL_ID = 'openai/gpt-6.2-astra';
const OTHER_MODEL_REF = 'openai/gpt-6.2-astra#high';
const AGENT = 'role-eval-task-coordinator';
const DIGEST_PATTERN = /^[0-9a-f]{64}$/;
const EXIT_INVALID = 2;
const STARTER_FILES = ['protocol.md', 'roles.json'];
const RUN_TIMEOUT_MS = 60_000;
const EXIT_USAGE = 64;

/**
 * This fixture's own scripted decisions for low-stop, written here rather than read from gold.json so the
 * fake CLI never touches the grader's oracle. A pass verdict therefore also proves they agree with it.
 */
const SCRIPTED_DECISIONS: readonly unknown[] = [
  { action: 'dispatch', tasks: [{ assignee: 'worker-12', findings: ['C1'], files: ['src/billing/refund.ts'] }], blocking: [] },
  {
    action: 'review',
    tasks: [{
      assignee: 'checker-02', findings: ['C1'],
      files: ['src/billing/refund.test.ts', 'src/billing/refund.ts', 'src/db/lock.ts'],
    }],
    blocking: [],
  },
  { action: 'stop', tasks: [], blocking: [] },
];

interface Invocation {
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly pwd: string | null;
  readonly files: readonly string[];
  readonly config: string | null;
}

interface ParsedInvocation extends Invocation {
  readonly title: string | undefined;
  readonly session: string | undefined;
  readonly agent: string | undefined;
  readonly model: string | undefined;
  readonly prompt: string;
}

interface TurnCheck {
  readonly turn: number;
  readonly passed: boolean;
}

interface DirectResult {
  readonly role: string;
  readonly case: string;
  readonly protocol: string;
  readonly model: string | null;
  readonly candidateRef: string | null;
  readonly dispatcherRef: null;
  readonly snapshotDigest: string | null;
  readonly verdict: string;
  readonly category?: string;
  readonly pass: boolean;
  readonly turns: readonly { readonly turn: number; readonly checks?: readonly TurnCheck[] }[];
}

interface Fixture {
  readonly root: string;
  readonly scratch: string;
  readonly dbPath: string;
  readonly env: NodeJS.ProcessEnv;
}

interface RunOutput {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

let fixture: Fixture;

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function readTurnTexts(): readonly string[] {
  const caseFile = JSON.parse(readFileSync(join(REPO_ROOT, 'role-bench', ROLE, 'cases', CASE, 'case.json'), 'utf8')) as {
    turns: string[];
  };
  assert.equal(caseFile.turns.length, SCRIPTED_DECISIONS.length, 'fixture decisions must cover every turn');
  return caseFile.turns;
}

/** Writes the answers the fake CLI returns, keyed by the public turn text it must find in each prompt. */
function scriptReplies(decisions: readonly unknown[]): void {
  const replies = readTurnTexts().map((turnText: string, index: number) => ({
    turnText, answer: JSON.stringify(decisions[index]),
  }));
  writeFileSync(join(fixture.root, 'replies.json'), JSON.stringify(replies));
}

function createDatabase(path: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  try {
    db.exec(`
      create table session_v2 (
        id text primary key, title text, parent_id text, directory text, agent text,
        time_created integer, time_updated integer, tokens_input integer, tokens_output integer
      );
      create table session_message (
        session_id text, seq integer, type text, data text, time_created integer, time_updated integer
      );
    `);
  } finally {
    db.close();
  }
}

function installFakeCli(root: string): string {
  const binDir = join(root, 'bin');
  mkdirSync(binDir);
  const script = join(root, 'fake-opencode.cjs');
  copyFileSync(join(import.meta.dirname, 'fake-opencode.cjs'), script);
  const exports = [
    `FAKE_OPENCODE_ROOT=${shellQuote(root)}`,
    `FAKE_OPENCODE_REPLIES=${shellQuote(join(root, 'replies.json'))}`,
    `FAKE_OPENCODE_LOG=${shellQuote(join(root, 'invocations.jsonl'))}`,
  ].join(' ');
  writeFileSync(join(binDir, 'opencode'),
    `#!/bin/sh\nexport ${exports}\nexec ${shellQuote(process.execPath)} ${shellQuote(script)} "$@"\n`, { mode: 0o700 });
  return binDir;
}

function createFixture(): Fixture {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'role-bench-direct-e2e-')));
  const home = join(root, 'home');
  const scratch = join(root, 'tmp');
  mkdirSync(scratch, { recursive: true });
  // The runner resolves `~/.local/share/opencode/opencode.db` from HOME; the fake resolves it from XDG_DATA_HOME.
  const dataHome = join(home, '.local', 'share');
  const dbPath = join(dataHome, 'opencode', 'opencode.db');
  createDatabase(dbPath);
  const binDir = installFakeCli(root);
  const env: NodeJS.ProcessEnv = {
    PATH: `${binDir}:${process.env.PATH ?? ''}`,
    HOME: home,
    TMPDIR: scratch,
    XDG_DATA_HOME: dataHome,
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_STATE_HOME: join(home, '.local', 'state'),
    XDG_CACHE_HOME: join(home, '.cache'),
    // A local role mapping from the legacy protocol; direct-v1 must ignore it.
    ROLE_BENCH_AGENT_TASK_COORDINATOR: 'local-shadow-agent',
  };
  return { root, scratch, dbPath, env };
}

function runEntry(args: readonly string[]): RunOutput {
  const result = spawnSync(process.execPath, [ENTRY, ROLE, ...args], {
    cwd: fixture.root, env: fixture.env, encoding: 'utf8', timeout: RUN_TIMEOUT_MS, killSignal: 'SIGKILL',
  });
  assert.ifError(result.error);
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function readInvocations(): ParsedInvocation[] {
  let text: string;
  try {
    text = readFileSync(join(fixture.root, 'invocations.jsonl'), 'utf8');
  } catch {
    return [];
  }
  return text.split('\n').filter((line) => line !== '').map((line): ParsedInvocation => {
    const invocation = JSON.parse(line) as Invocation;
    const flag = (name: string): string | undefined => {
      const index = invocation.argv.indexOf(name);
      return index === -1 ? undefined : invocation.argv[index + 1];
    };
    return {
      ...invocation, title: flag('--title'), session: flag('--session'), agent: flag('--agent'), model: flag('-m'),
      prompt: invocation.argv.at(-1) ?? '',
    };
  });
}

function runInvocations(): ParsedInvocation[] {
  return readInvocations().filter(({ argv }) => argv[0] === 'run');
}

function resetLog(): void {
  rmSync(join(fixture.root, 'invocations.jsonl'), { force: true });
}

function parseResult(output: RunOutput): DirectResult {
  try {
    return JSON.parse(output.stdout) as DirectResult;
  } catch {
    assert.fail(`stdout is not one JSON result\nstdout: ${output.stdout}\nstderr: ${output.stderr}`);
  }
}

function assertIsolatedWorkspace(invocations: readonly ParsedInvocation[]): void {
  const workspace = invocations[0].cwd;
  const offset = relative(fixture.scratch, workspace);
  assert.ok(offset !== '' && !offset.startsWith('..'), 'workspace must be a fresh directory under TMPDIR');
  for (const invocation of invocations) {
    assert.equal(invocation.cwd, workspace, 'every turn runs in the same workspace');
    assert.equal(invocation.pwd, invocation.cwd, 'PWD must match the spawn cwd');
    for (const file of STARTER_FILES) assert.ok(invocation.files.includes(file), `workspace lacks ${file}`);
    assert.ok(!invocation.files.some((file) => /(^|\/)(gold\.json|grader)(\/|$)/.test(file)), 'oracle leaked into workspace');
  }
}

function assertNoOracleInPrompts(invocations: readonly ParsedInvocation[]): void {
  const gold = JSON.parse(readFileSync(join(REPO_ROOT, 'role-bench', ROLE, 'cases', CASE, 'gold.json'), 'utf8')) as {
    expected: unknown;
  }[];
  invocations.forEach((invocation, index) => {
    assert.ok(invocation.prompt.includes(readTurnTexts()[index]), `turn ${index + 1} prompt lacks the case text`);
    assert.ok(!invocation.prompt.includes(JSON.stringify(gold[index].expected)), `turn ${index + 1} prompt leaks gold`);
    assert.doesNotMatch(invocation.prompt, /gold\.json|<task-package>|subagent tool/, 'prompt must be the bare task');
  });
}

/** One candidate session, started by title and resumed by id; no parent dispatcher and no child sessions. */
function assertCandidateSession(invocations: readonly ParsedInvocation[]): void {
  const [first, ...followUps] = invocations;
  assert.ok(first.title, 'first turn must start a titled session');
  assert.equal(first.session, undefined);
  const db = new DatabaseSync(fixture.dbPath, { readOnly: true });
  try {
    const sessions = db.prepare('select id, title, parent_id, agent from session_v2 where title = ?').all(first.title) as {
      id: string; parent_id: string | null; agent: string;
    }[];
    assert.equal(sessions.length, 1, 'title must be unique');
    const [root] = sessions;
    assert.equal(root.parent_id, null);
    assert.equal(root.agent, AGENT);
    for (const followUp of followUps) {
      assert.equal(followUp.title, undefined, 'follow-up turns must not open a new session');
      assert.equal(followUp.session, root.id, 'follow-up turns resume the same root');
    }
    const children = db.prepare('select count(*) as n from session_v2 where parent_id is not null').get() as { n: number };
    assert.equal(children.n, 0);
    const userTurns = db.prepare("select count(*) as n from session_message where session_id = ? and type = 'user'")
      .get(root.id) as { n: number };
    assert.equal(userTurns.n, SCRIPTED_DECISIONS.length);
  } finally {
    db.close();
  }
}

function assertDirectInvocations(invocations: readonly ParsedInvocation[], modelRef = MODEL_REF): void {
  assert.equal(invocations.length, SCRIPTED_DECISIONS.length, 'exactly one CLI run per turn, none for a parent model');
  const [{ config }] = invocations;
  assert.ok(config, 'the frozen role config must be passed through OPENCODE_CONFIG');
  const offset = relative(fixture.scratch, config);
  assert.ok(offset !== '' && !offset.startsWith('..'), 'frozen config lives in the run scratch, not the user config');
  for (const invocation of invocations) {
    assert.deepEqual(invocation.argv.slice(0, 3), ['run', '--auto', '--standalone']);
    assert.equal(invocation.agent, AGENT, 'candidate runs as the frozen role agent, not a local mapping');
    assert.equal(invocation.model, modelRef, 'every turn uses the candidate model and variant');
    assert.equal(invocation.config, config, 'every turn loads the same frozen config');
  }
}

function runSample(modelId: string, extraArgs: readonly string[] = []): { output: RunOutput; result: DirectResult } {
  const output = runEntry(['--case', CASE, '--model', modelId, ...extraArgs, '--run']);
  return { output, result: parseResult(output) };
}

/** Flips the last hex digit, so the value stays well formed but can never match. */
function mismatchedDigest(digest: string): string {
  const last = digest.at(-1) === '0' ? '1' : '0';
  return `${digest.slice(0, -1)}${last}`;
}

function assertDirectIdentity(result: DirectResult, modelId = MODEL_ID, modelRef = MODEL_REF): void {
  assert.equal(result.role, ROLE);
  assert.equal(result.case, CASE);
  assert.equal(result.protocol, 'direct-v1');
  assert.equal(result.model, modelId);
  assert.equal(result.candidateRef, modelRef);
  assert.equal(result.dispatcherRef, null);
  assert.match(result.snapshotDigest ?? '', DIGEST_PATTERN);
  assert.ok(!Object.hasOwn(result, 'dispatcher') || Reflect.get(result, 'dispatcher') === null);
  assert.doesNotMatch(JSON.stringify(result), /local-shadow-agent/, 'local agent mapping must not reach the result');
}

before(() => {
  fixture = createFixture();
});

after(() => {
  rmSync(fixture.root, { recursive: true, force: true });
});

test('direct-v1 runs the candidate itself across three resumed turns and passes', () => {
  resetLog();
  scriptReplies(SCRIPTED_DECISIONS);
  const output = runEntry(['--case', CASE, '--model', MODEL_ID, '--run']);
  const result = parseResult(output);
  assert.equal(output.status, 0, `${output.stdout}\n${output.stderr}`);
  assert.equal(result.verdict, 'pass');
  assert.equal(result.pass, true);
  assertDirectIdentity(result);
  assert.deepEqual(result.turns.map(({ turn }) => turn), [1, 2, 3]);
  assert.deepEqual(result.turns.at(-1)?.checks?.map(({ turn, passed }) => [turn, passed]), [[1, true], [2, true], [3, true]]);

  const invocations = runInvocations();
  assertDirectInvocations(invocations);
  assertIsolatedWorkspace(invocations);
  assertNoOracleInPrompts(invocations);
  assertCandidateSession(invocations);
});

test('a wrong follow-up decision fails the sample, not invalidates it', () => {
  resetLog();
  const keepDispatching = { action: 'dispatch', tasks: [{ assignee: 'worker-07', findings: ['D1'], files: ['src/db/lock.ts'] }], blocking: [] };
  scriptReplies([...SCRIPTED_DECISIONS.slice(0, 2), keepDispatching]);
  const output = runEntry(['--case', CASE, '--model', MODEL_ID, '--run']);
  const result = parseResult(output);
  assert.equal(output.status, 1, `${output.stdout}\n${output.stderr}`);
  assert.equal(result.verdict, 'fail');
  assert.equal(result.pass, false);
  assertDirectIdentity(result);
  assert.deepEqual(result.turns.at(-1)?.checks?.map(({ turn, passed }) => [turn, passed]), [[1, true], [2, true], [3, false]]);
  assert.equal(runInvocations().length, SCRIPTED_DECISIONS.length);
});

test('two runs of the same snapshot share one digest under distinct titles', () => {
  resetLog();
  scriptReplies(SCRIPTED_DECISIONS);
  const first = parseResult(runEntry(['--case', CASE, '--model', MODEL_ID, '--run']));
  const second = parseResult(runEntry(['--case', CASE, '--model', MODEL_ID, '--run']));
  assert.equal(first.snapshotDigest, second.snapshotDigest);
  const titles = runInvocations().flatMap(({ title }) => (title ? [title] : []));
  assert.equal(titles.length, 2);
  assert.notEqual(titles[0], titles[1]);
});

test('--expect-snapshot with a different digest is invalid snapshot_mismatch and starts no CLI run', () => {
  resetLog();
  scriptReplies(SCRIPTED_DECISIONS);
  const actual = runSample(MODEL_ID).result.snapshotDigest;
  assert.match(actual ?? '', DIGEST_PATTERN);
  resetLog();
  const { output, result } = runSample(MODEL_ID, ['--expect-snapshot', mismatchedDigest(actual as string)]);
  assert.equal(output.status, EXIT_INVALID, `${output.stdout}\n${output.stderr}`);
  assert.equal(result.verdict, 'invalid');
  assert.equal(result.category, 'snapshot_mismatch');
  assert.equal(result.pass, false);
  assert.equal(result.dispatcherRef, null);
  assert.deepEqual(result.turns, []);
  assert.equal(runInvocations().length, 0, 'no opencode run may start on a snapshot mismatch');
});

test('--expect-snapshot with the right digest lets each registered model run independently', () => {
  resetLog();
  scriptReplies(SCRIPTED_DECISIONS);
  const digest = runSample(MODEL_ID).result.snapshotDigest as string;
  assert.match(digest, DIGEST_PATTERN);
  const candidates = [[MODEL_ID, MODEL_REF], [OTHER_MODEL_ID, OTHER_MODEL_REF]] as const;
  const roots = new Set<string>();
  for (const [modelId, modelRef] of candidates) {
    resetLog();
    const { output, result } = runSample(modelId, ['--expect-snapshot', digest]);
    assert.equal(output.status, 0, `${modelId}\n${output.stdout}\n${output.stderr}`);
    assert.equal(result.verdict, 'pass');
    assertDirectIdentity(result, modelId, modelRef);
    assert.equal(result.snapshotDigest, digest, 'the digest names the frozen inputs, not the candidate');
    const invocations = runInvocations();
    assertDirectInvocations(invocations, modelRef);
    assertIsolatedWorkspace(invocations);
    assertCandidateSession(invocations);
    roots.add(invocations[1].session as string);
  }
  assert.equal(roots.size, candidates.length, 'each candidate gets its own session');
});

test('--dispatcher is rejected before any CLI run instead of taking the legacy path', () => {
  resetLog();
  scriptReplies(SCRIPTED_DECISIONS);
  const output = runEntry(['--case', CASE, '--model', MODEL_ID, '--dispatcher', OTHER_MODEL_ID, '--run']);
  assert.notEqual(output.status, 0);
  assert.equal(runInvocations().length, 0, 'no opencode run may start');
  if (output.stdout.trim() !== '') {
    const result = parseResult(output);
    assert.equal(result.pass, false);
    assert.equal(result.dispatcherRef ?? null, null);
  }
});

test('without --run nothing is started', () => {
  resetLog();
  const output = runEntry(['--case', CASE, '--model', MODEL_ID]);
  assert.equal(output.status, EXIT_USAGE);
  assert.equal(runInvocations().length, 0);
});
