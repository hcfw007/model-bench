import type { DatabaseSync } from 'node:sqlite';

import type { RecordedTrace } from '../../runners/lib/trace.ts';
import { numberValue, parseRecord, record } from '../../runners/lib/trace-events.ts';

/** How the candidate's final reply of the current turn ended; anything else is rejected as invalid evidence. */
export type TurnFinish = 'stop' | 'length';

export interface DirectEvidence {
  readonly rootId: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly finish: TurnFinish;
}

export interface DirectExpectation {
  readonly agent: string;
  readonly modelRef: string;
  /** The exact prompt sent for the current turn. */
  readonly task: string;
  /** Root session of earlier turns; undefined exactly on turn 1. */
  readonly priorRoot: string | undefined;
}

interface ModelIdentity {
  readonly providerID: string;
  readonly id: string;
  readonly variant: string | undefined;
}

interface StoredMessage {
  readonly type: string;
  readonly data: Record<string, unknown> | undefined;
}

interface RootSession {
  readonly parent_id: string | null;
  readonly agent: string | null;
  readonly tokens_input: number | null;
  readonly tokens_output: number | null;
}

/** Messages are deliberately generic: no session IDs, agent names, model refs or prompt text. */
export class DirectEvidenceError extends Error {
  constructor(message: string) {
    super(`direct evidence: ${message}`);
    this.name = 'DirectEvidenceError';
  }
}

function reject(message: string): never {
  throw new DirectEvidenceError(message);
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

/** OpenCode records the variant it resolved; with none configured it may record nothing or this name. */
const UNCONFIGURED_VARIANT = 'default';

function sameVariant(recorded: unknown, expected: string | undefined): boolean {
  if (expected !== undefined) return recorded === expected;
  return recorded === undefined || recorded === null || recorded === UNCONFIGURED_VARIANT;
}

function sameModel(value: unknown, expected: ModelIdentity): boolean {
  const model = record(value);
  return model?.providerID === expected.providerID && model.id === expected.id
    && sameVariant(model.variant, expected.variant);
}

function readRootSession(db: DatabaseSync, rootId: string): RootSession {
  const row = db.prepare('select parent_id, agent, tokens_input, tokens_output from session_v2 where id = ?')
    .get(rootId) as RootSession | undefined;
  if (!row) reject('root session row is missing');
  return row;
}

function readMessages(db: DatabaseSync, sessionId: string): StoredMessage[] {
  const rows = db.prepare('select type, data from session_message where session_id = ? order by seq')
    .all(sessionId) as unknown as { type: string; data: unknown }[];
  return rows.map((row): StoredMessage => ({ type: row.type, data: parseRecord(row.data) }));
}

function verifyRootTrace(trace: RecordedTrace, turn: number, priorRoot: string | undefined): void {
  if (!Number.isInteger(turn) || turn < 1) reject('invalid turn number');
  if ((turn === 1) !== (priorRoot === undefined)) reject('prior root must be given exactly for follow-up turns');
  if (priorRoot !== undefined && trace.sessionId !== priorRoot) reject('root session changed between turns');
  if (trace.incompleteSessions.includes(trace.sessionId)) reject('root trajectory is incomplete');
  if (trace.turns !== turn) reject(`root has ${trace.turns} user turns, expected ${turn}`);
}

/**
 * The session row may leave `agent` empty; when it is set it must match. Every reply must name the
 * candidate agent and model, so a host default agent or a model switch can never pass for the candidate.
 */
function verifyRole(session: RootSession, messages: readonly StoredMessage[], agent: string, model: ModelIdentity): void {
  if (session.parent_id !== null) reject('session is not a root session');
  if (session.agent !== null && session.agent !== '' && session.agent !== agent) reject('root session runs an unexpected agent');
  if (messages.some((message: StoredMessage): boolean => message.type === 'model-switched' || message.type === 'agent-switched')) {
    reject('root switched model or agent');
  }
  const replies = messages.filter((message: StoredMessage): boolean => message.type === 'assistant');
  if (replies.length === 0) reject('root produced no assistant reply');
  for (const reply of replies) {
    if (!reply.data) reject('root reply is unreadable');
    if (reply.data.agent !== agent) reject('root reply came from an unexpected agent');
    if (!sameModel(reply.data.model, model)) reject('root reply came from an unexpected model');
  }
}

/** Earlier turns were verified when they ran; this checks the current prompt and isolates its replies. */
function currentTurnSegment(messages: readonly StoredMessage[], turn: number, task: string): readonly StoredMessage[] {
  const requests = messages.flatMap((message: StoredMessage, index: number): number[] => message.type === 'user' ? [index] : []);
  if (requests.length !== turn) reject(`root has ${requests.length} user messages, expected ${turn}`);
  const text = messages[requests[turn - 1]].data?.text;
  if (typeof text !== 'string') reject('root request is unreadable');
  if (normalizeText(text) !== normalizeText(task)) reject('root did not receive the task verbatim');
  const segment = messages.slice(requests[turn - 1] + 1);
  if (!segment.some((message: StoredMessage): boolean => message.type === 'assistant')) reject('current turn has no assistant reply');
  return segment;
}

/**
 * A finished turn ends with idle:succeeded after a completed, error-free assistant reply. Only `stop` and
 * `length` are terminal states the candidate owns; a provider error, missing idle or any other finish
 * reason cannot be attributed and stays invalid. The caller decides what `length` means for scoring.
 */
function readFinish(segment: readonly StoredMessage[]): TurnFinish {
  const last = segment.at(-1);
  if (last?.type !== 'idle' || last.data?.outcome !== 'succeeded') reject('root did not finish the current turn successfully');
  const data = segment.findLast((message: StoredMessage): boolean => message.type === 'assistant')?.data;
  if (!data) reject('root has no final reply in the current turn');
  if (data.error !== undefined) reject('root final reply carries a provider error');
  if (numberValue(record(data.time)?.completed) === undefined) reject('root final reply is not completed');
  if (data.finish !== 'stop' && data.finish !== 'length') reject('root final reply has an unattributable finish reason');
  return data.finish;
}

/**
 * OpenCode V2 files worktree removal under the edit permission, so a role allowed to edit could reach it.
 * It deletes state outside the workspace, so it is never part of any role's allowlist.
 */
const ALWAYS_FORBIDDEN_TOOL = 'worktree_remove';

function isAlwaysForbidden(name: string): boolean {
  return name === ALWAYS_FORBIDDEN_TOOL || name.endsWith(`.${ALWAYS_FORBIDDEN_TOOL}`) || name.endsWith(`_${ALWAYS_FORBIDDEN_TOOL}`);
}

/**
 * True when the root called, in `turn`, a tool the frozen role does not allow, whatever the call's status:
 * a denied or failed attempt still counts. Delegation tools are judged separately and earlier by the caller.
 */
export function usedDisallowedTool(trace: RecordedTrace, allowedTools: readonly string[], turn: number): boolean {
  const allowed = new Set(allowedTools.filter((name: string): boolean => !isAlwaysForbidden(name)));
  return trace.toolCalls.some((call): boolean => call.sessionId === trace.sessionId && call.turn === turn
    && (isAlwaysForbidden(call.name) || !allowed.has(call.name)));
}

function tokenCount(value: number | null): number {
  return Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : 0;
}

/**
 * Attributes the turn to the candidate: the root session ran the role agent on the candidate model and
 * variant throughout, received exactly `task` for this turn, and finished it. A failure here is the harness's
 * fault and must invalidate the sample, never fail the candidate. Sessions under the root are not judged
 * here; the caller charges any delegation to the candidate once the root is attributed.
 */
export function verifyDirectTurn(
  db: DatabaseSync, trace: RecordedTrace, turn: number, expected: DirectExpectation,
): DirectEvidence {
  const { agent, modelRef, task, priorRoot } = expected;
  const model = parseModelRef(modelRef);
  verifyRootTrace(trace, turn, priorRoot);
  const session = readRootSession(db, trace.sessionId);
  const messages = readMessages(db, trace.sessionId);
  verifyRole(session, messages, agent, model);
  const finish = readFinish(currentTurnSegment(messages, turn, task));
  return {
    rootId: trace.sessionId,
    inputTokens: tokenCount(session.tokens_input),
    outputTokens: tokenCount(session.tokens_output),
    finish,
  };
}
