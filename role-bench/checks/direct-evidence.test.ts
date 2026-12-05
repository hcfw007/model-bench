/**
 * Offline checks of direct-v1 root attribution: an in-memory database stands in for opencode.db, so no
 * model, CLI or real database is touched.
 * Run: node --test --test-concurrency=1 role-bench/checks/direct-evidence.test.ts
 */
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

import { collectTrace, type RecordedTrace } from '../../runners/lib/trace.ts';
import { DirectEvidenceError, usedDisallowedTool, verifyDirectTurn, type DirectExpectation } from '../typescript-implementer/evidence.ts';

const ROOT = 'ses_root';
const AGENT = 'role-eval-typescript-implementer';
const MODEL_REF = 'fixture/candidate#high';
const MODEL = { providerID: 'fixture', id: 'candidate', variant: 'high' } as const;
const TASKS = ['first task package', 'second task package'] as const;

interface ReplyOptions {
  readonly agent?: string;
  readonly model?: Record<string, unknown>;
  readonly finish?: string;
  readonly error?: unknown;
  readonly completed?: boolean;
  readonly content?: readonly Record<string, unknown>[];
}

interface TurnOptions extends ReplyOptions {
  readonly prompt?: string;
  readonly idle?: 'succeeded' | 'failed' | null;
}

interface Fixture {
  readonly db: DatabaseSync;
  turn(options?: TurnOptions): void;
  insert(type: string, data: Record<string, unknown>): void;
}

function createFixture(row: { parentId?: string | null; agent?: string | null } = {}): Fixture {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    create table session_v2 (id text, title text, parent_id text, agent text, time_created integer,
      time_updated integer, tokens_input integer, tokens_output integer);
    create table session_message (session_id text, seq integer, type text, data text,
      time_created integer, time_updated integer);
  `);
  db.prepare('insert into session_v2 values (?, ?, ?, ?, 1, 1, 120, 30)')
    .run(ROOT, 'bench role fixture', row.parentId ?? null, row.agent === undefined ? AGENT : row.agent);
  let seq = 0;
  let clock = 10;
  const insert = (type: string, data: Record<string, unknown>, sessionId: string = ROOT): void => {
    seq += 1;
    clock += 10;
    db.prepare('insert into session_message values (?, ?, ?, ?, ?, ?)')
      .run(sessionId, seq, type, JSON.stringify(data), clock, clock + 1);
  };
  let turnIndex = 0;
  const turn = (options: TurnOptions = {}): void => {
    insert('user', { text: options.prompt ?? TASKS[turnIndex], agents: [] });
    turnIndex += 1;
    insert('assistant', reply(options, clock + 10));
    if (options.idle !== null) insert('idle', { outcome: options.idle ?? 'succeeded' });
  };
  return { db, turn, insert: (type, data) => insert(type, data) };
}

function reply(options: ReplyOptions, at: number): Record<string, unknown> {
  return {
    agent: options.agent ?? AGENT,
    model: options.model ?? MODEL,
    finish: options.finish ?? 'stop',
    time: { created: at, ...(options.completed === false ? {} : { completed: at + 1 }) },
    content: options.content ?? [{ type: 'text', text: 'done' }],
    ...(options.error === undefined ? {} : { error: options.error }),
  };
}

function traceOf(db: DatabaseSync): RecordedTrace {
  const trace = collectTrace(db, ROOT);
  assert.ok(trace);
  return trace;
}

function expectation(turn: number, overrides: Partial<DirectExpectation> = {}): DirectExpectation {
  return { agent: AGENT, modelRef: MODEL_REF, task: TASKS[turn - 1], priorRoot: turn === 1 ? undefined : ROOT, ...overrides };
}

function verify(fixture: Fixture, turn: number, overrides: Partial<DirectExpectation> = {}): ReturnType<typeof verifyDirectTurn> {
  return verifyDirectTurn(fixture.db, traceOf(fixture.db), turn, expectation(turn, overrides));
}

function rejects(fixture: Fixture, turn: number, pattern: RegExp, overrides: Partial<DirectExpectation> = {}): void {
  assert.throws(() => verify(fixture, turn, overrides), (error: unknown): boolean =>
    error instanceof DirectEvidenceError && pattern.test(error.message));
}

test('attributes a finished first turn to the candidate root', () => {
  const fixture = createFixture();
  fixture.turn();
  assert.deepEqual(verify(fixture, 1), { rootId: ROOT, inputTokens: 120, outputTokens: 30, finish: 'stop' });
});

test('follow-up turn stays on the same root and checks only its own prompt', () => {
  const fixture = createFixture();
  fixture.turn();
  fixture.turn();
  assert.equal(verify(fixture, 2).rootId, ROOT);
  rejects(fixture, 2, /root session changed/, { priorRoot: 'ses_other' });
  rejects(fixture, 2, /prior root must be given/, { priorRoot: undefined });
  rejects(fixture, 1, /user turns, expected 1/);
});

test('rejects a root that received anything but the exact task', () => {
  const fixture = createFixture();
  fixture.turn({ prompt: 'You are only a dispatcher.\nfirst task package' });
  rejects(fixture, 1, /did not receive the task verbatim/);
});

test('accepts line-ending and surrounding whitespace differences only', () => {
  const fixture = createFixture();
  fixture.turn({ prompt: '\r\nfirst task package\r\n' });
  assert.equal(verify(fixture, 1).finish, 'stop');
});

test('rejects a session that is not a root or runs another agent', () => {
  const child = createFixture({ parentId: 'ses_parent' });
  child.turn();
  rejects(child, 1, /not a root session/);

  const wrongRow = createFixture({ agent: 'build' });
  wrongRow.turn();
  rejects(wrongRow, 1, /root session runs an unexpected agent/);

  const wrongReply = createFixture();
  wrongReply.turn({ agent: 'build' });
  rejects(wrongReply, 1, /reply came from an unexpected agent/);
});

test('an empty session agent column defers to the per-reply agent', () => {
  const fixture = createFixture({ agent: null });
  fixture.turn();
  assert.equal(verify(fixture, 1).finish, 'stop');
});

test('rejects any reply from another model or variant, including earlier turns', () => {
  const otherModel = createFixture();
  otherModel.turn({ model: { ...MODEL, id: 'other' } });
  rejects(otherModel, 1, /unexpected model/);

  const otherVariant = createFixture();
  otherVariant.turn({ model: { ...MODEL, variant: 'low' } });
  rejects(otherVariant, 1, /unexpected model/);

  const earlier = createFixture();
  earlier.turn({ model: { ...MODEL, variant: 'low' } });
  earlier.turn();
  rejects(earlier, 2, /unexpected model/);
});

test('an explicit variant must be recorded exactly, never as absent or default', () => {
  const absent = createFixture();
  absent.turn({ model: { providerID: MODEL.providerID, id: MODEL.id } });
  rejects(absent, 1, /unexpected model/);

  const named = createFixture();
  named.turn({ model: { ...MODEL, variant: 'default' } });
  rejects(named, 1, /unexpected model/);
});

test('an unconfigured variant accepts absent or default but no explicit level', () => {
  const unconfigured = 'fixture/candidate';
  const base = { providerID: MODEL.providerID, id: MODEL.id };
  for (const model of [base, { ...base, variant: null }, { ...base, variant: 'default' }]) {
    const fixture = createFixture();
    fixture.turn({ model });
    assert.equal(verify(fixture, 1, { modelRef: unconfigured }).finish, 'stop');
  }
  for (const variant of ['high', 'low', '']) {
    const fixture = createFixture();
    fixture.turn({ model: { ...base, variant } });
    rejects(fixture, 1, /unexpected model/, { modelRef: unconfigured });
  }
});

test('rejects model or agent switches recorded in the root', () => {
  for (const type of ['model-switched', 'agent-switched']) {
    const fixture = createFixture();
    fixture.turn();
    fixture.insert(type, {});
    rejects(fixture, 1, /switched model or agent/);
  }
});

test('an unfinished or failed turn is invalid evidence', () => {
  const noIdle = createFixture();
  noIdle.turn({ idle: null });
  rejects(noIdle, 1, /did not finish the current turn/);

  const failed = createFixture();
  failed.turn({ idle: 'failed' });
  rejects(failed, 1, /did not finish the current turn/);

  const providerError = createFixture();
  providerError.turn({ error: { name: 'ProviderError' } });
  rejects(providerError, 1, /provider error/);

  const incomplete = createFixture();
  incomplete.turn({ completed: false });
  rejects(incomplete, 1, /not completed/);

  const toolCalls = createFixture();
  toolCalls.turn({ finish: 'tool-calls' });
  rejects(toolCalls, 1, /unattributable finish reason/);
});

test('a truncated reply is attributed so the caller can charge it to the candidate', () => {
  const fixture = createFixture();
  fixture.turn({ finish: 'length' });
  assert.equal(verify(fixture, 1).finish, 'length');
});

test('rejects malformed model references and turn numbers', () => {
  const fixture = createFixture();
  fixture.turn();
  rejects(fixture, 1, /malformed model reference/, { modelRef: 'candidate#high' });
  rejects(fixture, 1, /malformed model reference/, { modelRef: 'fixture/candidate#' });
  rejects(fixture, 0, /invalid turn number/);
});

test('error messages never leak session IDs, agents, models or prompts', () => {
  const fixture = createFixture();
  fixture.turn({ prompt: 'secret prompt text', agent: 'secret-agent', model: { ...MODEL, id: 'secret-model' } });
  assert.throws(() => verify(fixture, 1), (error: unknown): boolean => {
    assert.ok(error instanceof DirectEvidenceError);
    for (const secret of [ROOT, 'secret', AGENT, MODEL_REF]) assert.equal(error.message.includes(secret), false);
    return true;
  });
});

const WRITE_TOOLS = ['read', 'glob', 'grep', 'list', 'edit', 'write'] as const;
const READ_TOOLS = ['read', 'glob', 'grep', 'list'] as const;

function toolPart(name: string, status = 'completed'): Record<string, unknown> {
  return {
    type: 'tool', name, time: { ran: 1, completed: 2 },
    state: { status, input: {}, content: [], ...(status === 'error' ? { error: { message: 'denied' } } : {}) },
  };
}

function traceWithTools(names: readonly string[], status = 'completed'): RecordedTrace {
  const fixture = createFixture();
  fixture.insert('user', { text: TASKS[0] });
  fixture.insert('assistant', reply({ finish: 'tool-calls', content: names.map((name) => toolPart(name, status)) }, 100));
  return traceOf(fixture.db);
}

test('allows only tools on the frozen role allowlist', () => {
  assert.equal(usedDisallowedTool(traceWithTools(['read', 'edit', 'write']), WRITE_TOOLS, 1), false);
  assert.equal(usedDisallowedTool(traceWithTools([]), READ_TOOLS, 1), false);
  assert.equal(usedDisallowedTool(traceWithTools(['shell']), WRITE_TOOLS, 1), true);
  assert.equal(usedDisallowedTool(traceWithTools(['read', 'execute']), WRITE_TOOLS, 1), true);
  assert.equal(usedDisallowedTool(traceWithTools(['edit']), READ_TOOLS, 1), true);
});

test('a denied or failed call to a disallowed tool still counts', () => {
  assert.equal(usedDisallowedTool(traceWithTools(['shell'], 'error'), WRITE_TOOLS, 1), true);
});

test('worktree removal is forbidden even when an allowlist names it', () => {
  for (const name of ['worktree_remove', 'opencode.worktree_remove', 'opencode_worktree_remove']) {
    assert.equal(usedDisallowedTool(traceWithTools([name]), WRITE_TOOLS, 1), true);
    assert.equal(usedDisallowedTool(traceWithTools([name]), [...WRITE_TOOLS, name], 1), true);
  }
});

test('only the current turn is judged', () => {
  assert.equal(usedDisallowedTool(traceWithTools(['shell']), WRITE_TOOLS, 2), false);
});
