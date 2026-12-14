import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  hasActiveOverlap, numberValue, record,
  type ActivityWindow, type ChildInvocation,
} from '../trace-events.ts';
import type { RecordedToolCall, RecordedTrace } from '../trace.ts';
import type { AgyStreamSummary } from './stream.ts';

export interface AgyTraceReader {
  readTranscript(sessionId: string): string | undefined;
  readTaskLog(logPath: string): string | undefined;
}

interface AgyToolCallSpec {
  readonly name: string;
  readonly args?: Record<string, unknown>;
}

interface AgyStep {
  readonly step_index: number;
  readonly source: string;
  readonly type: string;
  readonly status: string;
  readonly created_at?: string;
  readonly model?: string;
  readonly content?: string;
  readonly error?: string;
  readonly tool_calls?: readonly AgyToolCallSpec[];
}

interface ParsedTranscript {
  readonly steps: readonly AgyStep[];
  readonly malformed: boolean;
}

interface ParsedGenericContent {
  readonly startedAt?: number;
  readonly endedAt?: number;
  readonly body: string | undefined;
}

interface SystemInboxMessage {
  readonly timestamp?: number;
  readonly sender: string;
  readonly content: string;
}

interface SessionQueueItem {
  readonly id: string;
  readonly parentId: string | null;
  readonly depth: number;
}

// agy transcript timestamps are recorded at 1-second resolution; give a closing
// no-tool PLANNER_RESPONSE step 1000ms of activity so fast subagents have a
// non-zero interval and a well-defined first-idle boundary.
const CLOSING_STEP_ACTIVITY_MS = 1000;
// Completion times are truncated to the second, so the real end lies within the following 999ms.
// Widening the end keeps millisecond receipts printed by the command inside [startedAt, endedAt].
const SECOND_TRUNCATION_MS = 999;
// agy prefixes read_file output with a range header that opencode's read tool does not emit.
const READ_RANGE_HEADER = /^Showing lines \d+-\d+ of \d+\r?\n/;

function truncatedSecondEnd(at: number | undefined): number | undefined {
  return at === undefined ? undefined : at + SECOND_TRUNCATION_MS;
}

const EDIT_TOOL_NAMES = new Set([
  'edit_file', 'replace_file_content', 'multi_replace_file_content', 'sed_file',
]);
const WRITE_TOOL_NAMES = new Set(['write_to_file', 'write_file']);
const READ_TOOL_NAMES = new Set(['read_file', 'view_file']);

function readFileIfPresent(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch (error: unknown) {
    const code = record(error)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return undefined;
    throw error;
  }
}

export function createFsAgyReader(brainDir: string): AgyTraceReader {
  return {
    readTranscript(sessionId: string): string | undefined {
      return readFileIfPresent(join(brainDir, sessionId, '.system_generated', 'logs', 'transcript_full.jsonl'));
    },
    readTaskLog(logPath: string): string | undefined {
      const resolved = logPath.startsWith('file://') ? fileURLToPath(logPath) : logPath;
      return readFileIfPresent(resolved);
    },
  };
}

function parseTimestamp(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const ms = Date.parse(value.trim());
  return Number.isFinite(ms) ? ms : undefined;
}

function parseToolCalls(raw: unknown): readonly AgyToolCallSpec[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const specs: AgyToolCallSpec[] = [];
  for (const item of raw) {
    const obj = record(item);
    if (!obj || typeof obj.name !== 'string') continue;
    specs.push({ name: obj.name, args: record(obj.args) });
  }
  return specs;
}

function parseTranscript(raw: string): ParsedTranscript {
  const steps: AgyStep[] = [];
  let malformed = false;
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      malformed = true;
      continue;
    }
    const obj = record(parsed);
    const stepIndex = numberValue(obj?.step_index);
    if (!obj || stepIndex === undefined || typeof obj.type !== 'string') {
      malformed = true;
      continue;
    }
    steps.push({
      step_index: stepIndex,
      source: typeof obj.source === 'string' ? obj.source : '',
      type: obj.type,
      status: typeof obj.status === 'string' ? obj.status : '',
      created_at: typeof obj.created_at === 'string' ? obj.created_at : undefined,
      model: typeof obj.model === 'string' ? obj.model : undefined,
      content: typeof obj.content === 'string' ? obj.content : undefined,
      error: typeof obj.error === 'string' ? obj.error : undefined,
      tool_calls: parseToolCalls(obj.tool_calls),
    });
  }
  return { steps, malformed };
}

function parseGenericContent(content: string | undefined): ParsedGenericContent {
  if (content === undefined) return { body: undefined };
  let rest = content;
  let startedAt: number | undefined;
  let endedAt: number | undefined;

  const created = /^Created At:\s*([^\r\n]+)(?:\r?\n|$)/.exec(rest);
  if (created) {
    startedAt = parseTimestamp(created[1]);
    rest = rest.slice(created[0].length);
  }
  const completed = /^Completed At:\s*([^\r\n]+)(?:\r?\n|$)/.exec(rest);
  if (completed) {
    endedAt = parseTimestamp(completed[1]);
    rest = rest.slice(completed[0].length);
  }
  return { startedAt, endedAt, body: rest };
}

function parseSystemMessages(content: string | undefined): SystemInboxMessage[] {
  if (!content) return [];
  const blockMatch = /<SYSTEM_MESSAGE>\r?\n?([\s\S]*?)\r?\n?<\/SYSTEM_MESSAGE>/.exec(content);
  const block = blockMatch ? blockMatch[1] : content;
  const messages: SystemInboxMessage[] = [];
  const pattern = /\[Message\]\s+timestamp=(\S+)\s+sender=(\S+)\s+priority=\S+\s+content=([\s\S]*?)(?=\r?\n\[Message\]\s+timestamp=|$)/g;
  for (const match of block.matchAll(pattern)) {
    messages.push({
      timestamp: parseTimestamp(match[1]),
      sender: match[2],
      content: match[3],
    });
  }
  return messages;
}

function parseShellResult(text: string): { exitCode?: number; output: string | undefined } {
  const exitMatch = /Command exited with code (-?\d+)\./.exec(text);
  const exitCode = exitMatch ? Number(exitMatch[1]) : undefined;
  const outputMatch = /Command output:\r?\n([\s\S]*)$/.exec(text);
  if (outputMatch) {
    return { exitCode, output: outputMatch[1].replace(/\r\n/g, '\n') };
  }
  if (exitCode !== undefined) {
    return { exitCode, output: '' };
  }
  return { exitCode, output: text.replace(/\r\n/g, '\n') };
}

function resolveBackgroundShell(
  taskId: string,
  fallbackLogUri: string | undefined,
  steps: readonly AgyStep[],
  afterIndex: number,
  reader: AgyTraceReader,
): { endedAt?: number; exitCode?: number; output: string | undefined; finished: boolean } {
  for (let i = afterIndex + 1; i < steps.length; i++) {
    const step = steps[i];
    if (step.type !== 'SYSTEM_MESSAGE') continue;
    for (const msg of parseSystemMessages(step.content)) {
      if (msg.sender !== taskId || !msg.content.includes('finished with result:')) continue;
      const logMatch = /\r?\nLog:\s*(\S+)\s*$/.exec(msg.content);
      const logUri = logMatch?.[1] ?? fallbackLogUri;
      const resultBody = logMatch ? msg.content.slice(0, logMatch.index) : msg.content;
      const exitMatch = /Command exited with code (-?\d+)\./.exec(resultBody);
      const exitCode = exitMatch ? Number(exitMatch[1]) : undefined;
      const outputMatch = /Command output:\r?\n([\s\S]*)$/.exec(resultBody);
      let output: string | undefined;
      if (outputMatch) {
        output = outputMatch[1].replace(/\r\n/g, '\n');
      } else if (logUri) {
        const logContent = reader.readTaskLog(logUri);
        if (logContent !== undefined) {
          output = logContent.replace(/\r\n/g, '\n').replace(/\r$/, '');
        }
      } else if (exitCode !== undefined) {
        output = '';
      }
      return {
        finished: true,
        endedAt: msg.timestamp ?? parseTimestamp(step.created_at),
        exitCode,
        output,
      };
    }
  }
  return { finished: false, output: undefined };
}

function mapToolInput(rawName: string, args: Record<string, unknown>): { name: string; input: Record<string, unknown> } {
  if (rawName === 'run_command') {
    const command = args.CommandLine ?? args.command;
    const workdir = args.Cwd ?? args.cwd;
    return {
      name: 'shell',
      input: {
        ...(command !== undefined ? { command } : {}),
        ...(workdir !== undefined ? { workdir } : {}),
      },
    };
  }
  if (READ_TOOL_NAMES.has(rawName)) {
    const filePath = args.Path ?? args.AbsolutePath ?? args.filePath ?? args.path;
    const startLine = numberValue(args.StartLine);
    const endLine = numberValue(args.EndLine);
    const limit = endLine !== undefined
      ? (startLine !== undefined ? Math.max(0, endLine - startLine + 1) : endLine)
      : undefined;
    return {
      name: 'read',
      input: {
        ...(filePath !== undefined ? { filePath } : {}),
        ...(startLine !== undefined ? { offset: startLine } : {}),
        ...(limit !== undefined ? { limit } : {}),
      },
    };
  }
  if (EDIT_TOOL_NAMES.has(rawName)) {
    const filePath = args.Path ?? args.TargetFile ?? args.filePath ?? args.path;
    return {
      name: 'edit',
      input: { ...(filePath !== undefined ? { filePath } : {}) },
    };
  }
  if (WRITE_TOOL_NAMES.has(rawName)) {
    const filePath = args.Path ?? args.TargetFile ?? args.filePath ?? args.path;
    return {
      name: 'write',
      input: { ...(filePath !== undefined ? { filePath } : {}) },
    };
  }
  if (rawName === 'grep_search') {
    const pattern = args.Query ?? args.pattern;
    const path = args.SearchPath ?? args.path;
    const include = typeof args.Includes === 'string'
      ? args.Includes
      : Array.isArray(args.Includes) && args.Includes.length === 1 && typeof args.Includes[0] === 'string'
        ? args.Includes[0]
        : args.include;
    return {
      name: 'grep',
      input: {
        ...(pattern !== undefined ? { pattern } : {}),
        ...(path !== undefined ? { path } : {}),
        ...(include !== undefined ? { include } : {}),
      },
    };
  }
  if (rawName === 'find_by_name') {
    const pattern = args.Pattern ?? args.pattern;
    const path = args.SearchDirectory ?? args.SearchPath ?? args.path;
    return {
      name: 'glob',
      input: {
        ...(pattern !== undefined ? { pattern } : {}),
        ...(path !== undefined ? { path } : {}),
      },
    };
  }
  if (rawName === 'list_dir') {
    const path = args.DirectoryPath ?? args.Path ?? args.path;
    return {
      name: 'list',
      input: { ...(path !== undefined ? { path } : {}) },
    };
  }
  if (rawName === 'invoke_subagent') {
    return {
      name: 'task',
      input: {
        ...(args.Role !== undefined ? { description: args.Role } : {}),
        ...(args.Prompt !== undefined ? { prompt: args.Prompt } : {}),
        ...(args.TypeName !== undefined ? { subagent_type: args.TypeName } : {}),
      },
    };
  }
  return { name: rawName, input: { ...args } };
}

function subagentInputAt(args: Record<string, unknown>, baseInput: Record<string, unknown>, index: number): Record<string, unknown> {
  if (!Array.isArray(args.Subagents)) return baseInput;
  const entry = record(args.Subagents[index]);
  if (!entry) return baseInput;
  return {
    ...(entry.Role !== undefined ? { description: entry.Role } : {}),
    ...(entry.Prompt !== undefined ? { prompt: entry.Prompt } : {}),
    ...(entry.TypeName !== undefined ? { subagent_type: entry.TypeName } : {}),
  };
}

function messageTurn(rootInputTimes: readonly number[], at: number | undefined): number {
  if (rootInputTimes.length === 0) return 0;
  if (at === undefined) return rootInputTimes.length;
  const next = rootInputTimes.findIndex((time: number): boolean => time > at);
  if (next === -1) return rootInputTimes.length;
  return Math.max(1, next);
}

function buildChildInvocation(
  sessionId: string,
  parentId: string,
  steps: readonly AgyStep[],
): ChildInvocation | undefined {
  if (steps.length === 0) return undefined;
  const start = parseTimestamp(steps[0].created_at);
  if (start === undefined) return undefined;

  const activity: ActivityWindow[] = [];
  let end = start;
  let closed = false;

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const current = parseTimestamp(step.created_at);
    const isClosingPlanner = step.type === 'PLANNER_RESPONSE' && (!step.tool_calls || step.tool_calls.length === 0);
    if (isClosingPlanner) {
      if (current !== undefined) {
        const closingEnd = current + CLOSING_STEP_ACTIVITY_MS;
        activity.push({ start: current, end: closingEnd });
        end = Math.max(end, closingEnd);
      }
      closed = true;
      break;
    }
    if (i + 1 < steps.length) {
      const next = parseTimestamp(steps[i + 1].created_at);
      if (current !== undefined && next !== undefined && current < next) {
        activity.push({ start: current, end: next });
        end = Math.max(end, next);
      }
    }
  }

  if (!closed) {
    const last = steps.at(-1)!;
    const lastTime = parseTimestamp(last.created_at);
    const lastCompleted = last.type === 'GENERIC' ? parseGenericContent(last.content).endedAt : undefined;
    if (lastTime !== undefined && lastCompleted !== undefined && lastTime < lastCompleted) {
      activity.push({ start: lastTime, end: lastCompleted });
    }
    end = Math.max(end, lastCompleted ?? 0, lastTime ?? 0);
  }

  if (activity.length === 0 || end <= start) return undefined;
  return { sessionId, parentId, start, end, activity };
}

function aggregateTokens(turnStreams: readonly AgyStreamSummary[]): { tokensInput: number; tokensOutput: number } {
  // agy stream-json result.usage is cumulative across turns of the same conversation
  // (verified against multi-turn samples where num_turns increments and usage equals the sum
  // of all PLANNER_RESPONSE steps so far). Use the latest result.usage and only add step_update
  // usages from trailing turns that did not produce a result event (e.g. timeout).
  let lastResultIndex = -1;
  for (let i = turnStreams.length - 1; i >= 0; i--) {
    if (turnStreams[i].usage !== undefined) {
      lastResultIndex = i;
      break;
    }
  }

  const totals: { input_tokens: number; output_tokens: number; thinking_tokens: number; cache_read_tokens: number } = lastResultIndex >= 0
    ? { ...turnStreams[lastResultIndex].usage! }
    : { input_tokens: 0, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0 };

  const seenTrailingSteps = new Set<number>();
  for (let i = lastResultIndex + 1; i < turnStreams.length; i++) {
    for (const [stepIndex, stepUsage] of turnStreams[i].stepUsages) {
      if (seenTrailingSteps.has(stepIndex)) continue;
      seenTrailingSteps.add(stepIndex);
      totals.input_tokens += stepUsage.input_tokens;
      totals.output_tokens += stepUsage.output_tokens;
      totals.thinking_tokens += stepUsage.thinking_tokens;
      totals.cache_read_tokens += stepUsage.cache_read_tokens;
    }
  }

  const tokensInput = Math.max(0, Math.round(totals.input_tokens + totals.cache_read_tokens));
  const tokensOutput = Math.max(0, Math.round(totals.output_tokens - totals.thinking_tokens));
  return { tokensInput, tokensOutput };
}

function mapToolCallsForPlanner(
  plannerStep: AgyStep,
  plannerIndex: number,
  steps: readonly AgyStep[],
  sid: string,
  parentId: string | null,
  turn: number,
  rootInputTimes: readonly number[],
  reader: AgyTraceReader,
): RecordedToolCall[] {
  const specs = plannerStep.tool_calls;
  if (!specs || specs.length === 0) return [];

  const resultEntries: Array<{ step: AgyStep; index: number }> = [];
  for (let j = plannerIndex + 1; j < steps.length && resultEntries.length < specs.length; j++) {
    const candidate = steps[j];
    if (candidate.type === 'PLANNER_RESPONSE' || candidate.type === 'USER_INPUT') break;
    if (candidate.type === 'GENERIC') resultEntries.push({ step: candidate, index: j });
  }

  const emitted: RecordedToolCall[] = [];
  specs.forEach((spec, partIndex): void => {
    const args = spec.args ?? {};
    const { name, input } = mapToolInput(spec.name, args);
    const matched = resultEntries[partIndex];
    const resultStep = matched?.step;
    const parsedContent = parseGenericContent(resultStep?.content);
    const startedAt = parsedContent.startedAt
      ?? parseTimestamp(resultStep?.created_at)
      ?? parseTimestamp(plannerStep.created_at);
    let endedAt = truncatedSecondEnd(parsedContent.endedAt);
    let status = resultStep?.status === 'DONE' ? 'completed'
      : resultStep?.status === 'ERROR' ? 'error'
      : resultStep?.status === 'RUNNING' ? 'running'
      : 'running';
    let exitCode: number | undefined;
    let rawOutput = parsedContent.body;
    const error = status === 'error' ? (resultStep?.error ?? 'tool error') : undefined;

    if (name === 'shell' && resultStep) {
      if (resultStep.status === 'RUNNING') {
        const body = parsedContent.body ?? '';
        const taskMatch = /background task with task id:\s*(\S+)/.exec(body);
        const logMatch = /Task logs are available at:\s*(\S+)/.exec(body);
        if (taskMatch) {
          const bg = resolveBackgroundShell(taskMatch[1], logMatch?.[1], steps, matched.index, reader);
          if (bg.finished) {
            status = 'completed';
            endedAt = truncatedSecondEnd(bg.endedAt);
            exitCode = bg.exitCode;
            rawOutput = bg.output;
          } else {
            status = 'running';
            endedAt = undefined;
            rawOutput = undefined;
          }
        } else {
          status = 'running';
          endedAt = undefined;
          rawOutput = undefined;
        }
      } else if (resultStep.status === 'DONE' && parsedContent.body !== undefined) {
        const parsedShell = parseShellResult(parsedContent.body);
        exitCode = parsedShell.exitCode;
        rawOutput = parsedShell.output;
      } else if (resultStep.status === 'ERROR' && parsedContent.body !== undefined) {
        const exitMatch = /Command exited with code (-?\d+)\./.exec(parsedContent.body);
        if (exitMatch) exitCode = Number(exitMatch[1]);
      }
    }

    if (name === 'read' && rawOutput !== undefined) rawOutput = rawOutput.replace(READ_RANGE_HEADER, '');

    const successful = status === 'completed' && (exitCode === undefined || exitCode === 0);
    const callTurn = parentId === null ? turn : messageTurn(rootInputTimes, startedAt);
    const baseCall: Omit<RecordedToolCall, 'input' | 'childSessionId'> = {
      name,
      status,
      turn: callTurn,
      sessionId: sid,
      parentId,
      seq: plannerStep.step_index,
      partIndex,
      exitCode,
      output: successful ? (rawOutput ?? '') : '',
      outputCaptured: rawOutput !== undefined,
      startedAt,
      endedAt,
      ...(error !== undefined ? { error } : {}),
    };

    if (name === 'task') {
      const childIds = parsedContent.body
        ? [...parsedContent.body.matchAll(/"conversationId"\s*:\s*"([^"]+)"/g)].map((m) => m[1])
        : [];
      if (childIds.length > 1) {
        childIds.forEach((childId, childIndex): void => {
          emitted.push({
            ...baseCall,
            input: subagentInputAt(args, input, childIndex),
            childSessionId: childId,
          });
        });
        return;
      }
      emitted.push({
        ...baseCall,
        input,
        ...(childIds[0] !== undefined ? { childSessionId: childIds[0] } : {}),
      });
      return;
    }

    emitted.push({ ...baseCall, input });
  });

  return emitted;
}

function isRootUserTurn(step: AgyStep): boolean {
  return step.type === 'USER_INPUT' && step.source === 'USER_EXPLICIT';
}

export function collectAgyTrace(
  rootId: string | null,
  turnStreams: readonly AgyStreamSummary[],
  reader: AgyTraceReader,
): RecordedTrace | null {
  if (!rootId) return null;
  const rootRaw = reader.readTranscript(rootId);
  if (rootRaw === undefined) return null;

  const rootParsed = parseTranscript(rootRaw);
  const rootSteps = rootParsed.steps;
  const rootInputs = rootSteps.filter(isRootUserTurn);
  const rootInputTimes = rootInputs.map((step) => parseTimestamp(step.created_at) ?? 0);
  const answersByTurn = rootInputs.map((): string => '');
  const finalObservedByTurn = rootInputs.map((): boolean => false);

  const toolCalls: RecordedToolCall[] = [];
  const toolErrors: Record<string, number> = {};
  const incompleteSessions = new Set<string>();
  const invocations: ChildInvocation[] = [];
  const visited = new Set<string>([rootId]);
  const queue: SessionQueueItem[] = [{ id: rootId, parentId: null, depth: 0 }];

  let subagentCount = 0;
  let maxAgentDepth = 0;
  let compactionCount = 0;
  let modelSwitches = 0;

  while (queue.length > 0) {
    const current = queue.shift()!;
    const { id: sid, parentId, depth } = current;
    const isRoot = parentId === null;

    let parsed: ParsedTranscript;
    if (isRoot) {
      parsed = rootParsed;
      if (parsed.malformed) incompleteSessions.add(sid);
    } else {
      const raw = reader.readTranscript(sid);
      if (raw === undefined) {
        incompleteSessions.add(sid);
        continue;
      }
      parsed = parseTranscript(raw);
      const lastStep = parsed.steps.at(-1);
      if (parsed.malformed || !lastStep || lastStep.status !== 'DONE') {
        incompleteSessions.add(sid);
      }
      const invocation = buildChildInvocation(sid, parentId, parsed.steps);
      if (invocation) invocations.push(invocation);
    }

    let turnCursor = 0;
    let prevModel: string | undefined;
    for (let i = 0; i < parsed.steps.length; i++) {
      const step = parsed.steps[i];
      if (isRoot && isRootUserTurn(step)) {
        turnCursor += 1;
        continue;
      }
      if (/compact/i.test(step.type)) {
        compactionCount += 1;
      }
      if (step.type !== 'PLANNER_RESPONSE') continue;

      if (isRoot && step.model) {
        if (prevModel !== undefined && step.model !== prevModel) modelSwitches += 1;
        prevModel = step.model;
      }

      const mapped = mapToolCallsForPlanner(step, i, parsed.steps, sid, parentId, turnCursor, rootInputTimes, reader);
      for (const call of mapped) {
        toolCalls.push(call);
        if (call.status !== 'completed') {
          toolErrors[call.name] = (toolErrors[call.name] ?? 0) + 1;
        }
        if (call.name === 'task' && call.childSessionId && !visited.has(call.childSessionId)) {
          visited.add(call.childSessionId);
          subagentCount += 1;
          const childDepth = depth + 1;
          if (childDepth > maxAgentDepth) maxAgentDepth = childDepth;
          queue.push({ id: call.childSessionId, parentId: sid, depth: childDepth });
        }
      }

      if (isRoot && turnCursor > 0) {
        const turnIndex = turnCursor - 1;
        const hasTools = Boolean(step.tool_calls && step.tool_calls.length > 0);
        const turnStream = turnStreams[turnIndex];
        const turnSucceeded = turnStream?.hasResult === true && turnStream?.resultStatus === 'SUCCESS';
        const hasFinal = turnSucceeded && step.status === 'DONE' && !hasTools;
        finalObservedByTurn[turnIndex] = hasFinal;
        answersByTurn[turnIndex] = hasFinal ? (step.content ?? '') : '';
      }
    }
  }

  const subagentsParallel = invocations.some((first: ChildInvocation, index: number): boolean =>
    invocations.slice(index + 1).some((second: ChildInvocation): boolean =>
      first.parentId === second.parentId && hasActiveOverlap([first, second])));

  const { tokensInput, tokensOutput } = aggregateTokens(turnStreams);

  const firstRootTs = parseTimestamp(rootSteps[0]?.created_at);
  const lastRootStep = rootSteps.at(-1);
  const lastRootTs = lastRootStep
    ? (lastRootStep.type === 'GENERIC'
      ? (parseGenericContent(lastRootStep.content).endedAt ?? parseTimestamp(lastRootStep.created_at))
      : parseTimestamp(lastRootStep.created_at))
    : undefined;
  const durationSec = firstRootTs !== undefined && lastRootTs !== undefined
    ? Math.max(0, Math.round((lastRootTs - firstRootTs) / 1000))
    : 0;

  return {
    sessionId: rootId,
    turns: rootInputs.length,
    toolCalls,
    toolErrors,
    subagentCount,
    maxAgentDepth,
    subagentsParallel,
    compactionCount,
    modelSwitches,
    tokensInput,
    tokensOutput,
    finalText: answersByTurn.at(-1) ?? '',
    answersByTurn,
    finalObservedByTurn,
    invocations,
    incompleteSessions: [...incompleteSessions],
    durationSec,
  };
}
