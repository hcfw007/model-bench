import type { DatabaseSync } from 'node:sqlite';

import type { RecordedToolCall, RecordedTrace } from '../../runners/lib/trace.ts';
import { numberValue, parseRecord, record } from '../../runners/lib/trace-events.ts';

/** How the candidate's final reply of the current turn ended; anything else is rejected as invalid evidence. */
export type ChildFinish = 'stop' | 'length';

export interface DispatchEvidence {
  readonly childId: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly finish: ChildFinish;
}

interface ModelIdentity {
  readonly providerID: string;
  readonly id: string;
  readonly variant: string | undefined;
}

interface ChildMessage {
  readonly type: string;
  readonly data: Record<string, unknown> | undefined;
}

interface ChildSession {
  readonly id: string;
  readonly agent: string | null;
  readonly tokens_input: number;
  readonly tokens_output: number;
}

const DISPATCH_TOOL = 'subagent';

/** Messages are deliberately generic: no session IDs, agent names, model refs or prompt text. */
export class DispatchEvidenceError extends Error {
  constructor(message: string) {
    super(`dispatch evidence: ${message}`);
    this.name = 'DispatchEvidenceError';
  }
}

function reject(message: string): never {
  throw new DispatchEvidenceError(message);
}

function normalizeText(text: string): string {
  return text.replace(/\r\n?/g, '\n').trim();
}

function parseModelRef(modelRef: string): ModelIdentity {
  const [base, variant, ...rest] = modelRef.split('#');
  const slash = base.indexOf('/');
  if (rest.length > 0 || slash <= 0 || slash === base.length - 1 || variant === '') reject('malformed model reference');
  return { providerID: base.slice(0, slash), id: base.slice(slash + 1), variant };
}

function sameModel(value: unknown, expected: ModelIdentity): boolean {
  const model = record(value);
  return model?.providerID === expected.providerID && model.id === expected.id
    && (model.variant ?? undefined) === expected.variant;
}

/**
 * Grandchildren are allowed here on purpose: once the child is proven to be the candidate, the caller
 * judges any nested dispatch as the candidate's own violation instead of discarding the sample.
 */
function verifyRootTrace(trace: RecordedTrace, turn: number): void {
  if (!Number.isInteger(turn) || turn < 1) reject('invalid turn number');
  if (trace.incompleteSessions.includes(trace.sessionId)) reject('root trajectory is incomplete');
  if (trace.turns !== turn) reject(`root has ${trace.turns} user turns, expected ${turn}`);
  if (trace.finalObservedByTurn[turn - 1] !== true) reject('root has not finished the current turn');
}

function rootDispatches(trace: RecordedTrace, turn: number): RecordedToolCall[] {
  const rootCalls = trace.toolCalls.filter((call: RecordedToolCall): boolean => call.sessionId === trace.sessionId);
  if (rootCalls.some((call: RecordedToolCall): boolean => call.name !== DISPATCH_TOOL)) {
    reject('root used a tool other than subagent dispatch');
  }
  for (let round = 1; round <= turn; round += 1) {
    const calls = rootCalls.filter((call: RecordedToolCall): boolean => call.turn === round);
    if (calls.length !== 1) reject(`turn ${round} has ${calls.length} dispatches, expected 1`);
    if (calls[0].status !== 'completed' || calls[0].error !== undefined) reject(`turn ${round} dispatch did not succeed`);
  }
  if (rootCalls.length !== turn) reject('root dispatched outside a user turn');
  return rootCalls;
}

function verifyDispatchInput(
  call: RecordedToolCall, agent: string, modelRef: string, task: string, priorChild: string | undefined,
): void {
  const { input } = call;
  if (input.agent !== agent) reject('dispatch targeted an unexpected agent');
  // Recorded dispatches carry provider/id only; the variant is proven by the child replies.
  if (input.model !== modelRef && input.model !== modelRef.split('#')[0]) reject('dispatch requested an unexpected model');
  if (typeof input.prompt !== 'string' || normalizeText(input.prompt) !== normalizeText(task)) {
    reject('dispatch prompt differs from the task');
  }
  if (priorChild === undefined) {
    if (input.sessionID !== undefined) reject('first dispatch must not resume a session');
    return;
  }
  if (input.sessionID !== priorChild) reject('follow-up dispatch did not resume the prior child');
  if (call.childSessionId !== priorChild) reject('follow-up dispatch ran in a different child');
}

function readChild(db: DatabaseSync, rootId: string): ChildSession {
  const rows = db.prepare(`select id, agent, tokens_input, tokens_output from session_v2
    where parent_id = ? order by time_created`).all(rootId) as unknown as ChildSession[];
  if (rows.length !== 1) reject('expected exactly one direct child session');
  return rows[0];
}

function readSessionMessages(db: DatabaseSync, sessionId: string): ChildMessage[] {
  const rows = db.prepare('select type, data from session_message where session_id = ? order by seq')
    .all(sessionId) as unknown as { type: string; data: unknown }[];
  return rows.map((row): ChildMessage => ({ type: row.type, data: parseRecord(row.data) }));
}

/** A dispatcher on the wrong model or variant would put samples from different setups into one ranking. */
function verifyDispatcherModel(messages: readonly ChildMessage[], model: ModelIdentity): void {
  if (messages.some((message: ChildMessage): boolean => message.type === 'model-switched')) reject('root switched model');
  const replies = messages.filter((message: ChildMessage): boolean => message.type === 'assistant');
  if (replies.length === 0) reject('root produced no assistant reply');
  for (const reply of replies) {
    if (!reply.data) reject('root reply is unreadable');
    if (!sameModel(reply.data.model, model)) reject('root reply came from an unexpected model');
  }
}

function verifyChildRole(child: ChildSession, messages: readonly ChildMessage[], agent: string, model: ModelIdentity): void {
  if (child.agent !== agent) reject('child session runs an unexpected agent');
  if (messages.some((message: ChildMessage): boolean => message.type === 'model-switched' || message.type === 'agent-switched')) {
    reject('child switched model or agent');
  }
  const replies = messages.filter((message: ChildMessage): boolean => message.type === 'assistant');
  if (replies.length === 0) reject('child produced no assistant reply');
  for (const reply of replies) {
    if (!reply.data) reject('child reply is unreadable');
    if (reply.data.agent !== agent) reject('child reply came from an unexpected agent');
    if (!sameModel(reply.data.model, model)) reject('child reply came from an unexpected model');
  }
}

/** Platform prefix prepended to the first prompt of a freshly spawned subagent. */
const SPAWN_PREAMBLE = 'You are a subagent spawned by another session.';

function verifyChildTurns(messages: readonly ChildMessage[], turn: number, task: string): ChildFinish {
  const requests = messages.flatMap((message: ChildMessage, index: number): number[] => message.type === 'user' ? [index] : []);
  if (requests.length !== turn) reject(`child has ${requests.length} user turns, expected ${turn}`);
  const text = messages[requests[turn - 1]].data?.text;
  if (typeof text !== 'string') reject('child request is unreadable');
  const received = normalizeText(text);
  const expected = normalizeText(task);
  const delivered = received === expected
    || (turn === 1 && received.startsWith(SPAWN_PREAMBLE) && normalizeText(received.slice(SPAWN_PREAMBLE.length)) === expected);
  if (!delivered) reject('child did not receive the task verbatim');
  return readChildFinish(messages.slice(requests[turn - 1] + 1));
}

/**
 * A finished run ends with idle:succeeded after a completed, error-free assistant reply. Only `stop` and
 * `length` are verifiable terminal states the candidate owns; a provider error, missing idle or any other
 * finish reason cannot be attributed and stays invalid. The caller decides what `length` means for scoring.
 */
function readChildFinish(segment: readonly ChildMessage[]): ChildFinish {
  const last = segment.at(-1);
  if (last?.type !== 'idle' || last.data?.outcome !== 'succeeded') reject('child did not finish the current turn successfully');
  const reply = segment.findLast((message: ChildMessage): boolean => message.type === 'assistant');
  const data = reply?.data;
  if (!data) reject('child has no final reply in the current turn');
  if (data.error !== undefined) reject('child final reply carries a provider error');
  if (numberValue(record(data.time)?.completed) === undefined) reject('child final reply is not completed');
  if (data.finish !== 'stop' && data.finish !== 'length') reject('child final reply has an unattributable finish reason');
  return data.finish;
}

export interface DispatchExpectation {
  readonly agent: string;
  readonly modelRef: string;
  readonly dispatcherRef: string;
  readonly task: string;
  readonly priorChild: string | undefined;
}

/**
 * Attributes the turn: proves the root ran on the dispatcher model and dispatched exactly the task to one
 * direct child that ran as the candidate agent and model and finished the turn. Anything that fails here
 * is the harness or dispatcher's fault and must invalidate the sample, never fail the candidate.
 * `trace` is the root trace already collected for this turn; nested sessions under the child are allowed.
 */
export function verifyDispatch(
  db: DatabaseSync, trace: RecordedTrace, turn: number, expected: DispatchExpectation,
): DispatchEvidence {
  const { agent, modelRef, dispatcherRef, task, priorChild } = expected;
  const model = parseModelRef(modelRef);
  const dispatcherModel = parseModelRef(dispatcherRef);
  if ((turn === 1) !== (priorChild === undefined)) reject('prior child must be given exactly for follow-up turns');
  verifyRootTrace(trace, turn);
  verifyDispatcherModel(readSessionMessages(db, trace.sessionId), dispatcherModel);
  const child = readChild(db, trace.sessionId);
  if (priorChild !== undefined && child.id !== priorChild) reject('child session changed between turns');
  if (trace.incompleteSessions.includes(child.id)) reject('child trajectory is incomplete');

  const dispatches = rootDispatches(trace, turn);
  if (dispatches.some((call: RecordedToolCall): boolean => call.childSessionId !== child.id)) {
    reject('a dispatch is not linked to the child session');
  }
  verifyDispatchInput(dispatches[turn - 1], agent, modelRef, task, priorChild);

  const messages = readSessionMessages(db, child.id);
  verifyChildRole(child, messages, agent, model);
  const finish = verifyChildTurns(messages, turn, task);
  return { childId: child.id, inputTokens: child.tokens_input, outputTokens: child.tokens_output, finish };
}
