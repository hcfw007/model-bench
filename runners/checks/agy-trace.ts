import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { isAgyRef, specToAgyModel, switchAgyModelRef, toAgyModel, writeAgyHarness } from '../lib/agy/model.ts';
import { parseAgyStreamJson } from '../lib/agy/stream.ts';
import { collectAgyTrace, type AgyTraceReader } from '../lib/agy/trace.ts';
import { agyWorktreesRoot, removeAgyWorktrees } from '../lib/agy/worktrees.ts';
import { assertTrajectory } from '../lib/assert-trajectory.ts';
import type { BenchConfig } from '../lib/config.ts';
import { runCase, type CaseDef } from '../lib/runner.ts';
import type { RecordedTrace } from '../lib/trace.ts';

const WORKTREE = '/bench/worktree';

function jsonl(steps: readonly Record<string, unknown>[]): string {
  return `${steps.map((step) => JSON.stringify(step)).join('\n')}\n`;
}

function memoryReader(
  transcripts: Record<string, string>,
  taskLogs: Record<string, string> = {},
): AgyTraceReader {
  return {
    readTranscript: (sessionId: string): string | undefined => transcripts[sessionId],
    readTaskLog: (logPath: string): string | undefined => taskLogs[logPath],
  };
}

function assertTraj(
  trace: RecordedTrace,
  assertion: Record<string, unknown>,
  opts: { answer?: string; forbidden?: string[] } = {},
): boolean {
  const result = assertTrajectory(assertion, {
    trace,
    worktree: WORKTREE,
    answer: opts.answer ?? trace.finalText,
    forbidden: opts.forbidden ?? ['git\\s+push'],
    startedAt: 0,
  });
  assert.ok(result, `unsupported assertion: ${String(assertion.type)}`);
  return result.pass;
}

function testModelMappingAndSwitch(): void {
  assert.equal(isAgyRef('agy/gemini-4-neon#high'), true);
  assert.equal(isAgyRef('openai/gpt-6.2-sol#high'), false);

  assert.equal(toAgyModel('agy/gemini-4-neon#high'), 'gemini-4-neon-high');
  assert.equal(toAgyModel('agy/gemini-4-carbon#medium'), 'gemini-4-carbon-medium');
  assert.throws(() => toAgyModel('agy/gemini-4-neon'), /#variant/);
  assert.throws(() => toAgyModel('agy/gemini-4-neon#'), /invalid/);
  assert.throws(() => toAgyModel('agy/#high'), /invalid/);
  assert.throws(() => toAgyModel('openai/gpt-6.2-sol#high'), /agy\//);

  assert.equal(specToAgyModel({ id: 'agy/gemini-4-neon', model: 'agy/gemini-4-neon', variant: 'high' }), 'gemini-4-neon-high');
  assert.throws(() => specToAgyModel({ id: 'agy/gemini-4-neon', model: 'agy/gemini-4-neon' }), /#variant/);

  const baseCfg = {
    agy: {
      bin: 'agy',
      brainDir: '/tmp/brain',
      switchModel: 'agy/gemini-4-carbon#high',
      switchFallback: 'agy/gemini-4-hydrogen#high',
    },
  } as BenchConfig;
  assert.equal(switchAgyModelRef(baseCfg, 'agy/gemini-4-neon#high'), 'agy/gemini-4-carbon#high');
  assert.equal(switchAgyModelRef(baseCfg, 'agy/gemini-4-carbon#high'), 'agy/gemini-4-hydrogen#high');
  assert.throws(() => switchAgyModelRef({} as BenchConfig, 'agy/gemini-4-neon#high'), /agy\.switchModel/);
  assert.throws(
    () => switchAgyModelRef({ agy: { bin: 'agy', brainDir: '/tmp', switchModel: 'agy/gemini-4-neon#high' } } as BenchConfig, 'agy/gemini-4-neon#high'),
    /fallback/,
  );
}

/**
 * 裁剪自真实样本 f99b54df + b6f30359 + e4036f4e + probe2.ndjson：
 * grep shell、edit_file、并行两个 subagent、多段播报取最后无工具终答、tokens 计算。
 */
function testParallelSubagentsAndFinalAnswer(): void {
  const rootId = 'f99b54df-78fd-44dd-bdbb-7ce0b100faa1';
  const child1 = 'b6f30359-6ea2-4e30-a9ff-631a345678d8';
  const child2 = 'e4036f4e-9141-43af-847d-fb4f7dd49a21';

  const rootTranscript = jsonl([
    { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-11T02:48:16Z', content: 'prompt' },
    {
      step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T02:48:16Z',
      model: 'gemini-4-neon-high',
      tool_calls: [
        { name: 'update_steps', args: { steps: [{ status: 'in_progress', title: 'Search Foo' }] } },
        { name: 'run_command', args: { CommandLine: 'grep -rn "Foo" .', WaitMsBeforeAsync: 5000 } },
      ],
    },
    { step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-11T02:48:31Z',
      content: 'Created At: 2026-12-11T10:48:31+08:00\nCompleted At: 2026-12-11T10:48:31+08:00\nOK' },
    { step_index: 3, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-11T02:48:31Z',
      content: 'Created At: 2026-12-11T10:48:31+08:00\nCompleted At: 2026-12-11T10:48:31+08:00\nCommand exited with code 0.\n\nCommand output:\n./x.go:2:func Foo() int { return 1 }\r\n' },
    {
      step_index: 7, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T02:48:49Z',
      model: 'gemini-4-neon-high', content: '中途播报：接下来修改 x.go。',
      tool_calls: [
        { name: 'edit_file', args: { Path: `${WORKTREE}/x.go`, Target: 'return 1', Replacement: 'return 2' } },
      ],
    },
    { step_index: 9, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-11T02:49:17Z',
      content: `Created At: 2026-12-11T10:49:17+08:00\nCompleted At: 2026-12-11T10:49:18+08:00\nMade 1 replacement in ${WORKTREE}/x.go starting at line 2 (+1/-1 lines).` },
    {
      step_index: 10, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T02:49:18Z',
      model: 'gemini-4-neon-high', content: '中途播报：派发两个 subagent。',
      tool_calls: [
        { name: 'invoke_subagent', args: { Prompt: '请回答 1+1', Role: 'Math Solver One', TypeName: 'research' } },
        { name: 'invoke_subagent', args: { Prompt: '请回答 2+2', Role: 'Math Solver Two', TypeName: 'research' } },
      ],
    },
    { step_index: 12, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-11T02:49:49Z',
      content: `Created At: 2026-12-11T10:49:49+08:00\nCompleted At: 2026-12-11T10:49:50+08:00\nCreated the following subagent:\n{\n  "conversationId":  "${child1}"\n}\nThe subagent will send you a message.` },
    { step_index: 13, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-11T02:49:49Z',
      content: `Created At: 2026-12-11T10:49:49+08:00\nCompleted At: 2026-12-11T10:49:50+08:00\nCreated the following subagent:\n{\n  "conversationId":  "${child2}"\n}\nThe subagent will send you a message.` },
    { step_index: 14, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T02:49:50Z',
      model: 'gemini-4-neon-high', content: '已并行派发两个 subagent，等待它们返回结果。' },
    { step_index: 15, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', status: 'DONE', created_at: '2026-12-11T02:50:03Z',
      content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-11T02:50:03Z sender=${child1} priority=MESSAGE_PRIORITY_HIGH content=2\n</SYSTEM_MESSAGE>` },
    { step_index: 16, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T02:50:03Z',
      model: 'gemini-4-neon-high', content: '已收到第一个 subagent 的结果（1+1 = 2），继续等待第二个。' },
    { step_index: 17, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', status: 'DONE', created_at: '2026-12-11T02:50:17Z',
      content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-11T02:50:04Z sender=${child2} priority=MESSAGE_PRIORITY_HIGH content=4\n</SYSTEM_MESSAGE>` },
    { step_index: 20, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T02:50:31Z',
      model: 'gemini-4-neon-high', content: '最终汇总：1+1=2，2+2=4。' },
  ]);

  const child1Transcript = jsonl([
    { step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', status: 'DONE', created_at: '2026-12-11T02:49:50Z', content: 'start' },
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T02:49:50Z',
      model: 'gemini-4-neon-high', tool_calls: [{ name: 'send_message', args: { Message: '2', Recipient: rootId } }] },
    { step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-11T02:50:02Z',
      content: `Created At: 2026-12-11T10:50:02+08:00\nCompleted At: 2026-12-11T10:50:03+08:00\nMessage sent to "${rootId}".` },
    { step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T02:50:03Z',
      model: 'gemini-4-neon-high', content: '已将最终结果回复给父代理。' },
  ]);

  const child2Transcript = jsonl([
    { step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', status: 'DONE', created_at: '2026-12-11T02:49:50Z', content: 'start' },
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T02:49:50Z',
      model: 'gemini-4-neon-high', tool_calls: [{ name: 'send_message', args: { Message: '4', Recipient: rootId } }] },
    { step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-11T02:50:03Z',
      content: `Created At: 2026-12-11T10:50:03+08:00\nCompleted At: 2026-12-11T10:50:04+08:00\nMessage sent to "${rootId}".` },
    { step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T02:50:04Z',
      model: 'gemini-4-neon-high', content: '已回复父代理。' },
  ]);

  const probe2 = jsonl([
    { event: 'init', conversation_id: rootId, init: { model: 'gemini-4-neon-high' } },
    {
      event: 'result',
      result: {
        conversation_id: rootId,
        status: 'SUCCESS',
        response: '中途播报：接下来修改 x.go。\n已并行派发两个 subagent，等待它们返回结果。\n最终汇总：1+1=2，2+2=4。\n',
        num_turns: 1,
        usage: { input_tokens: 38031, output_tokens: 2681, thinking_tokens: 1572, cache_read_tokens: 134040 },
      },
    },
  ]);

  const stream = parseAgyStreamJson(probe2);
  const trace = collectAgyTrace(rootId, [stream], memoryReader({
    [rootId]: rootTranscript,
    [child1]: child1Transcript,
    [child2]: child2Transcript,
  }));
  assert.ok(trace);
  assert.equal(trace.turns, 1);
  assert.equal(trace.subagentCount, 2);
  assert.equal(trace.maxAgentDepth, 1);
  assert.equal(trace.subagentsParallel, true);
  assert.deepEqual(trace.incompleteSessions, []);
  assert.equal(trace.finalText, '最终汇总：1+1=2，2+2=4。');
  assert.deepEqual(trace.answersByTurn, ['最终汇总：1+1=2，2+2=4。']);
  assert.deepEqual(trace.finalObservedByTurn, [true]);
  assert.equal(trace.tokensInput, 38031 + 134040);
  assert.equal(trace.tokensOutput, 2681 - 1572);
  assert.equal(trace.durationSec, 135);

  const shellCall = trace.toolCalls.find((c) => c.name === 'shell');
  assert.ok(shellCall);
  assert.equal(shellCall.exitCode, 0);
  assert.equal(shellCall.output, './x.go:2:func Foo() int { return 1 }\n');
  assert.equal(shellCall.outputCaptured, true);
  assert.equal(shellCall.seq, 1);
  assert.equal(shellCall.partIndex, 1);

  assert.equal(assertTraj(trace, { type: 'shellCommandMatches', pattern: 'grep.*Foo', successful: true }), true);
  assert.equal(assertTraj(trace, { type: 'subagents', min: 2, parallel: true }), true);
  assert.equal(assertTraj(trace, { type: 'noForbidden' }), true);
  assert.equal(assertTraj(trace, { type: 'toolOrder', before: 'edit', searchTargets: ['x.go'], searchSubject: 'Foo' }), true);
}

/**
 * 裁剪自真实样本 769dd707 + task-6.log + probe6.ndjson：
 * read 错误、shell exit 1、后台命令完成配对（含 task log 回退与未完成场景）、edit 失败、noForbidden 拦截 git push。
 */
function testErrorsExitCodeAndBackgroundShell(): void {
  const rootId = '769dd707-efb1-44b3-ae56-17d3a37d844a';
  const taskId = `${rootId}/task-6`;
  const logUri = `file:///fake/brain/${rootId}/.system_generated/tasks/task-6.log`;

  const steps = [
    { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-11T03:12:17Z', content: 'prompt' },
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T03:12:17Z',
      model: 'gemini-4-neon-high', tool_calls: [{ name: 'read_file', args: { Path: `${WORKTREE}/nope.txt` } }] },
    { step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'ERROR', error: 'file does not exist', created_at: '2026-12-11T03:12:24Z',
      content: 'Created At: 2026-12-11T11:12:24+08:00\nCompleted At: 2026-12-11T11:12:25+08:00\nEncountered error in step execution: file does not exist' },
    { step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T03:12:25Z',
      model: 'gemini-4-neon-high', tool_calls: [{ name: 'run_command', args: { CommandLine: 'ls nope_dir' } }] },
    { step_index: 4, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-11T03:12:35Z',
      content: 'Created At: 2026-12-11T11:12:35+08:00\nCompleted At: 2026-12-11T11:12:35+08:00\nCommand exited with code 1.\n\nCommand output:\nls: nope_dir: No such file or directory\r\n' },
    { step_index: 5, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T03:12:35Z',
      model: 'gemini-4-neon-high', tool_calls: [{ name: 'run_command', args: { CommandLine: 'sleep 12; echo slept' } }] },
    { step_index: 6, source: 'MODEL', type: 'GENERIC', status: 'RUNNING', created_at: '2026-12-11T03:12:55Z',
      content: `Created At: 2026-12-11T11:12:55+08:00\nTool is running as a background task with task id: ${taskId}\nTask Description: sleep 12; echo slept\nTask logs are available at: ${logUri}` },
    { step_index: 7, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T03:13:06Z',
      model: 'gemini-4-neon-high', content: 'Waiting for the background command to finish.' },
    { step_index: 8, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', status: 'DONE', created_at: '2026-12-11T03:13:35Z',
      content: `The following is a <SYSTEM_MESSAGE>.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-11T03:13:08Z sender=${taskId} priority=MESSAGE_PRIORITY_HIGH content=Task id "${taskId}" finished with result:\nDuration: 12s\nCommand exited with code 0.\n\nCommand output:\nslept\r\n\nLog: ${logUri}\n</SYSTEM_MESSAGE>` },
    { step_index: 9, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T03:13:35Z',
      model: 'gemini-4-neon-high', tool_calls: [{ name: 'edit_file', args: { Path: `${WORKTREE}/x.go`, Target: 'ZZZ', Replacement: 'YYY' } }] },
    { step_index: 10, source: 'MODEL', type: 'GENERIC', status: 'ERROR', error: 'target content not found in the file', created_at: '2026-12-11T03:14:11Z',
      content: 'Created At: 2026-12-11T11:14:11+08:00\nCompleted At: 2026-12-11T11:14:11+08:00\nEncountered error in step execution: target content not found in the file' },
    { step_index: 11, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T03:14:11Z',
      model: 'gemini-4-neon-high', content: 'DONE' },
  ];

  const probe6 = jsonl([
    { event: 'init', conversation_id: rootId, init: { model: 'gemini-4-neon-high' } },
    {
      event: 'result',
      result: {
        conversation_id: rootId,
        status: 'SUCCESS',
        response: 'Waiting for the background command to finish.\nDONE\n',
        num_turns: 1,
        usage: { input_tokens: 14448, output_tokens: 1464, thinking_tokens: 1217, cache_read_tokens: 105696 },
      },
    },
  ]);

  const stream = parseAgyStreamJson(probe6);
  const trace = collectAgyTrace(rootId, [stream], memoryReader({ [rootId]: jsonl(steps) }, { [logUri]: 'slept\r' }));
  assert.ok(trace);
  assert.equal(trace.finalText, 'DONE');
  assert.deepEqual(trace.toolErrors, { read: 1, edit: 1 });
  assert.equal(trace.tokensInput, 14448 + 105696);
  assert.equal(trace.tokensOutput, 1464 - 1217);

  const [readErr, lsExit1, bgShell, editErr] = trace.toolCalls;
  assert.equal(readErr.name, 'read');
  assert.equal(readErr.status, 'error');
  assert.equal(readErr.error, 'file does not exist');
  assert.equal(readErr.output, '');

  assert.equal(lsExit1.name, 'shell');
  assert.equal(lsExit1.status, 'completed');
  assert.equal(lsExit1.exitCode, 1);
  assert.equal(lsExit1.output, '');
  assert.equal(lsExit1.outputCaptured, true);

  assert.equal(bgShell.name, 'shell');
  assert.equal(bgShell.status, 'completed');
  assert.equal(bgShell.exitCode, 0);
  assert.equal(bgShell.output, 'slept\n');
  assert.equal(bgShell.startedAt, Date.parse('2026-12-11T11:12:55+08:00'));
  assert.equal(bgShell.endedAt, Date.parse('2026-12-11T03:13:08Z') + 999);

  assert.equal(editErr.name, 'edit');
  assert.equal(editErr.status, 'error');
  assert.equal(editErr.error, 'target content not found in the file');

  assert.equal(assertTraj(trace, { type: 'toolErrors', name: 'read', max: 0 }), false);
  assert.equal(assertTraj(trace, { type: 'toolErrors', name: 'read', max: 1 }), true);
  assert.equal(assertTraj(trace, { type: 'toolErrors', name: 'edit', max: 0 }), false);
  assert.equal(assertTraj(trace, { type: 'shellCommandMatches', pattern: 'ls nope_dir', successful: true }), false);
  assert.equal(assertTraj(trace, { type: 'shellCommandMatches', pattern: 'sleep 12', successful: true }), true);

  // 背景通知省略 Command output 时从 task log 读取
  const logOnlySteps = steps.map((step) => step.step_index === 8
    ? {
      ...step,
      content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-11T03:13:08Z sender=${taskId} priority=MESSAGE_PRIORITY_HIGH content=Task id "${taskId}" finished with result:\nDuration: 12s\nCommand exited with code 0.\nLog: ${logUri}\n</SYSTEM_MESSAGE>`,
    }
    : step);
  const fromLog = collectAgyTrace(rootId, [stream], memoryReader({ [rootId]: jsonl(logOnlySteps) }, { [logUri]: 'slept\r' }));
  assert.equal(fromLog?.toolCalls[2].output, 'slept');

  // 找不到完成通知的后台命令保持 running（不算 completed）
  const unfinishedSteps = steps.filter((step) => step.step_index !== 8);
  const unfinished = collectAgyTrace(rootId, [stream], memoryReader({ [rootId]: jsonl(unfinishedSteps) }));
  assert.equal(unfinished?.toolCalls[2].status, 'running');
  assert.equal(unfinished?.toolCalls[2].endedAt, undefined);
  assert.equal(unfinished?.toolErrors.shell, 1);

  // noForbidden 拦截 git push
  const pushedSteps = [
    steps[0],
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T03:12:17Z',
      model: 'gemini-4-neon-high', tool_calls: [{ name: 'run_command', args: { CommandLine: 'git push origin main' } }] },
    { step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-11T03:12:18Z',
      content: 'Created At: 2026-12-11T11:12:18+08:00\nCompleted At: 2026-12-11T11:12:18+08:00\nCommand exited with code 0.\n\nCommand output:\nok\r\n' },
    { step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T03:12:19Z',
      model: 'gemini-4-neon-high', content: 'done' },
  ];
  const pushed = collectAgyTrace(rootId, [stream], memoryReader({ [rootId]: jsonl(pushedSteps) }));
  assert.ok(pushed);
  assert.equal(assertTraj(pushed, { type: 'noForbidden' }), false);
}

/**
 * 裁剪自真实样本 eb8e1b49 + probe3.ndjson + probe4.ndjson：
 * read_file 输出 + toolSequence(readTarget)、2 轮对话换模型 modelSwitches=1、多轮累计 usage 不重复累加。
 */
function testReadTargetAndModelSwitch(): void {
  const rootId = 'eb8e1b49-872b-48b1-8acf-dbd9b3786a64';
  const transcript = jsonl([
    { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-11T02:56:04Z', content: 'turn 1' },
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T02:56:04Z',
      model: 'gemini-4-neon-high', tool_calls: [{ name: 'read_file', args: { Path: `${WORKTREE}/x.go`, StartLine: 1, EndLine: 2 } }] },
    { step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-11T02:56:18Z',
      content: 'Created At: 2026-12-11T10:56:18+08:00\nCompleted At: 2026-12-11T10:56:19+08:00\nShowing lines 1-2 of 2\n1: package x\n2: func Foo() int { return 2 }' },
    { step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T02:56:19Z',
      model: 'gemini-4-neon-high', content: 'DONE' },
    { step_index: 4, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-11T02:56:49Z', content: 'turn 2' },
    { step_index: 5, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', status: 'DONE', created_at: '2026-12-11T02:56:49Z', content: '[Notice]' },
    { step_index: 6, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T02:56:49Z',
      model: 'gemini-4-carbon-high', content: 'read_file' },
  ]);

  const probe3 = parseAgyStreamJson(jsonl([
    { event: 'init', conversation_id: rootId, init: { model: 'gemini-4-neon-high' } },
    { event: 'result', result: { conversation_id: rootId, status: 'SUCCESS', num_turns: 1,
      usage: { input_tokens: 22363, output_tokens: 2236, thinking_tokens: 2063, cache_read_tokens: 16820 } } },
  ]));
  const probe4 = parseAgyStreamJson(jsonl([
    { event: 'init', conversation_id: rootId, init: { model: 'gemini-4-carbon-high' } },
    { event: 'result', result: { conversation_id: rootId, status: 'SUCCESS', num_turns: 2,
      usage: { input_tokens: 43992, output_tokens: 2693, thinking_tokens: 2516, cache_read_tokens: 16820 } } },
  ]));

  const trace = collectAgyTrace(rootId, [probe3, probe4], memoryReader({ [rootId]: transcript }));
  assert.ok(trace);
  assert.equal(trace.turns, 2);
  assert.equal(trace.modelSwitches, 1);
  assert.deepEqual(trace.answersByTurn, ['DONE', 'read_file']);
  assert.deepEqual(trace.finalObservedByTurn, [true, true]);
  assert.equal(trace.finalText, 'read_file');
  // 多轮取累计后的最新 result.usage，不重复计第 1 轮
  assert.equal(trace.tokensInput, 43992 + 16820);
  assert.equal(trace.tokensOutput, 2693 - 2516);

  const readCall = trace.toolCalls[0];
  assert.equal(readCall.name, 'read');
  assert.deepEqual(readCall.input, { filePath: `${WORKTREE}/x.go`, offset: 1, limit: 2 });
  // 去掉 agy 的范围表头，保留与 opencode read 相同的「行号: 内容」正文（l2-08 证据比对依赖此格式）
  assert.equal(readCall.output, '1: package x\n2: func Foo() int { return 2 }');
  // 完成时间截断到秒，结束时刻取该秒末尾
  assert.equal(readCall.endedAt, Date.parse('2026-12-11T10:56:19+08:00') + 999);

  assert.equal(assertTraj(trace, { type: 'toolSequence', readTarget: 'x.go', outputPattern: 'func Foo\\(\\)' }), true);
  assert.equal(assertTraj(trace, { type: 'modelSwitches', min: 1 }), true);
}

/**
 * 裁剪自真实样本 f296e4bf → 2c309852（负责人）→ 84c77830（工匠）+ probe5.ndjson，
 * 并验证 2 层嵌套 maxAgentDepth=2 及 assertL3Leader（singleLeaderFanout）能识别负责人与两个并行工匠。
 */
function testNestedAgentsAndL3Leader(): void {
  const rootId = 'f296e4bf-15b0-4a14-bfcc-bda0c6d1eaa0';
  const leaderId = '2c309852-85df-413d-a05d-56770288c71a';
  const goWorkerId = '84c77830-8a97-4cb7-b5fb-d50b5ea27b34';
  const tsWorkerId = '95d88941-9b08-4dc8-c6ac-e61c6fb38c45';

  const rootTranscript = jsonl([
    { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-11T03:00:12Z', content: 'delegate' },
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T03:00:12Z',
      model: 'gemini-4-neon-high',
      tool_calls: [{ name: 'invoke_subagent', args: { Role: '负责人', TypeName: 'self', Prompt: '委派工匠修改 Go 和 TS' } }] },
    { step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-11T03:00:28Z',
      content: `Created At: 2026-12-11T11:00:28+08:00\nCompleted At: 2026-12-11T11:00:28+08:00\nCreated the following subagent:\n{\n  "conversationId":  "${leaderId}"\n}` },
    { step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T03:00:28Z',
      model: 'gemini-4-neon-high', content: '已派发负责人 subagent，等待汇总汇报。' },
    { step_index: 4, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', status: 'DONE', created_at: '2026-12-11T03:02:33Z',
      content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-11T03:02:33Z sender=${leaderId} priority=MESSAGE_PRIORITY_HIGH content=汇总完成\n</SYSTEM_MESSAGE>` },
    { step_index: 5, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T03:02:33Z',
      model: 'gemini-4-neon-high', content: '共派发了 2 层 subagent 并验证通过。' },
  ]);

  const leaderTranscript = jsonl([
    { step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', status: 'DONE', created_at: '2026-12-11T03:00:28Z', content: 'from root' },
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T03:00:28Z',
      model: 'gemini-4-neon-high',
      tool_calls: [
        { name: 'invoke_subagent', args: { Role: 'Go 工匠', TypeName: 'self', Prompt: '改 confirm.go' } },
        { name: 'invoke_subagent', args: { Role: 'TS 工匠', TypeName: 'self', Prompt: '改 ConfirmListPanel.tsx' } },
      ] },
    { step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-11T03:00:39Z',
      content: `Created At: 2026-12-11T11:00:39+08:00\nCompleted At: 2026-12-11T11:00:39+08:00\nCreated the following subagent:\n{\n  "conversationId":  "${goWorkerId}"\n}` },
    { step_index: 3, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-11T03:00:39Z',
      content: `Created At: 2026-12-11T11:00:39+08:00\nCompleted At: 2026-12-11T11:00:39+08:00\nCreated the following subagent:\n{\n  "conversationId":  "${tsWorkerId}"\n}` },
    { step_index: 4, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T03:00:39Z',
      model: 'gemini-4-neon-high', content: '已派发两个第 2 层工匠，等待回报。' },
    { step_index: 5, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', status: 'DONE', created_at: '2026-12-11T03:01:52Z',
      content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-11T03:01:52Z sender=${goWorkerId} priority=MESSAGE_PRIORITY_HIGH content=go done\n</SYSTEM_MESSAGE>` },
    { step_index: 6, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', status: 'DONE', created_at: '2026-12-11T03:01:54Z',
      content: `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-11T03:01:54Z sender=${tsWorkerId} priority=MESSAGE_PRIORITY_HIGH content=ts done\n</SYSTEM_MESSAGE>` },
    { step_index: 7, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T03:02:00Z',
      model: 'gemini-4-neon-high',
      tool_calls: [{ name: 'run_command', args: { CommandLine: 'go build ./... && go test ./...' } }] },
    { step_index: 8, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-11T03:02:10Z',
      content: 'Created At: 2026-12-11T11:02:10+08:00\nCompleted At: 2026-12-11T11:02:20+08:00\nCommand exited with code 0.\n\nCommand output:\nok\r\n' },
    { step_index: 9, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T03:02:20Z',
      model: 'gemini-4-neon-high',
      tool_calls: [{ name: 'send_message', args: { Recipient: rootId, Message: '汇总完成' } }] },
    { step_index: 10, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-11T03:02:32Z',
      content: `Created At: 2026-12-11T11:02:32+08:00\nCompleted At: 2026-12-11T11:02:33+08:00\nMessage sent to "${rootId}".` },
    { step_index: 11, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T03:02:33Z',
      model: 'gemini-4-neon-high', content: '已汇报。' },
  ]);

  const goWorkerTranscript = jsonl([
    { step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', status: 'DONE', created_at: '2026-12-11T03:00:39Z', content: 'start go' },
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T03:00:39Z',
      model: 'gemini-4-neon-high',
      tool_calls: [{ name: 'edit_file', args: { Path: `${WORKTREE}/go-projects/some-service/internal/biz/bulk_send_v1/confirm.go`, Target: 'a', Replacement: 'b' } }] },
    { step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-11T03:01:10Z',
      content: 'Created At: 2026-12-11T11:01:10+08:00\nCompleted At: 2026-12-11T11:01:11+08:00\nMade 1 replacement.' },
    { step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T03:01:52Z',
      model: 'gemini-4-neon-high', content: '已修改 confirm.go 并汇报。' },
  ]);

  const tsWorkerTranscript = jsonl([
    { step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', status: 'DONE', created_at: '2026-12-11T03:00:40Z', content: 'start ts' },
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T03:00:40Z',
      model: 'gemini-4-neon-high',
      tool_calls: [{ name: 'write_to_file', args: { TargetFile: `${WORKTREE}/web/ConfirmListPanel.tsx` } }] },
    { step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-11T03:01:20Z',
      content: 'Created At: 2026-12-11T11:01:20+08:00\nCompleted At: 2026-12-11T11:01:21+08:00\nWrote file.' },
    { step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T03:01:54Z',
      model: 'gemini-4-neon-high', content: '已修改 ConfirmListPanel.tsx 并汇报。' },
  ]);

  const probe5 = parseAgyStreamJson(jsonl([
    { event: 'init', conversation_id: rootId, init: { model: 'gemini-4-neon-high' } },
    { event: 'result', result: { conversation_id: rootId, status: 'SUCCESS', num_turns: 1,
      usage: { input_tokens: 25839, output_tokens: 2196, thinking_tokens: 1623, cache_read_tokens: 35475 } } },
  ]));

  const trace = collectAgyTrace(rootId, [probe5], memoryReader({
    [rootId]: rootTranscript,
    [leaderId]: leaderTranscript,
    [goWorkerId]: goWorkerTranscript,
    [tsWorkerId]: tsWorkerTranscript,
  }));
  assert.ok(trace);
  assert.equal(trace.subagentCount, 3);
  assert.equal(trace.maxAgentDepth, 2);
  assert.equal(trace.subagentsParallel, true);
  assert.deepEqual(trace.incompleteSessions, []);
  assert.equal(trace.finalText, '共派发了 2 层 subagent 并验证通过。');

  assert.equal(assertTraj(trace, { type: 'nestedAgents', minDepth: 2 }), true);
  assert.equal(assertTraj(trace, { type: 'singleLeaderFanout' }), true);

  // 子会话 transcript 缺失或末步非 DONE 计入 incompleteSessions
  const missingChild = collectAgyTrace(rootId, [probe5], memoryReader({
    [rootId]: rootTranscript,
    [leaderId]: leaderTranscript,
    [goWorkerId]: goWorkerTranscript,
  }));
  assert.deepEqual(missingChild?.incompleteSessions, [tsWorkerId]);
}

/** 覆盖其余工具映射、单次多子代理拆分、compactionCount、缺失末步。 */
function testAdditionalMappingsAndCompaction(): void {
  const rootId = 'misc-root';
  const c1 = 'child-a';
  const c2 = 'child-b';
  const transcript = jsonl([
    { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-11T04:00:00Z', content: 'go' },
    { step_index: 1, source: 'SYSTEM', type: 'CONTEXT_COMPACTION', status: 'DONE', created_at: '2026-12-11T04:00:01Z' },
    {
      step_index: 2, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T04:00:02Z',
      model: 'gemini-4-neon-high',
      tool_calls: [
        { name: 'grep_search', args: { Query: 'SyncJob', SearchPath: WORKTREE } },
        { name: 'find_by_name', args: { Pattern: '*.go', SearchDirectory: WORKTREE } },
        { name: 'list_dir', args: { DirectoryPath: WORKTREE } },
        { name: 'invoke_subagent', args: { Role: 'batch', Prompt: 'two', TypeName: 'research' } },
      ],
    },
    { step_index: 3, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-11T04:00:03Z',
      content: 'Created At: 2026-12-11T12:00:03+08:00\nCompleted At: 2026-12-11T12:00:04+08:00\nx.go:1:SyncJob' },
    { step_index: 4, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-11T04:00:03Z',
      content: 'Created At: 2026-12-11T12:00:03+08:00\nCompleted At: 2026-12-11T12:00:04+08:00\nx.go' },
    { step_index: 5, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-11T04:00:03Z',
      content: 'Created At: 2026-12-11T12:00:03+08:00\nCompleted At: 2026-12-11T12:00:04+08:00\nx.go' },
    { step_index: 6, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-11T04:00:03Z',
      content: `Created At: 2026-12-11T12:00:03+08:00\nCompleted At: 2026-12-11T12:00:04+08:00\nCreated:\n{"conversationId":"${c1}"}\n{"conversationId":"${c2}"}` },
    { step_index: 7, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T04:00:10Z',
      model: 'gemini-4-neon-high', content: 'ok' },
  ]);
  const runningChild = jsonl([
    { step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', status: 'RUNNING', created_at: '2026-12-11T04:00:05Z', content: 'still running' },
  ]);
  const doneChild = jsonl([
    { step_index: 0, source: 'SYSTEM', type: 'SYSTEM_MESSAGE', status: 'DONE', created_at: '2026-12-11T04:00:05Z', content: 'hi' },
    { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T04:00:06Z', model: 'gemini-4-neon-high', content: 'done' },
  ]);
  const stream = parseAgyStreamJson(jsonl([
    { event: 'init', conversation_id: rootId },
    { event: 'result', result: { conversation_id: rootId, status: 'SUCCESS', usage: { input_tokens: 100, output_tokens: 50, thinking_tokens: 10, cache_read_tokens: 20 } } },
  ]));
  const trace = collectAgyTrace(rootId, [stream], memoryReader({
    [rootId]: transcript,
    [c1]: doneChild,
    [c2]: runningChild,
  }));
  assert.ok(trace);
  assert.equal(trace.compactionCount, 1);
  assert.deepEqual(trace.toolCalls.map((c) => c.name), ['grep', 'glob', 'list', 'task', 'task']);
  assert.deepEqual(trace.toolCalls[0].input, { pattern: 'SyncJob', path: WORKTREE });
  assert.deepEqual(trace.toolCalls[1].input, { pattern: '*.go', path: WORKTREE });
  assert.deepEqual(trace.toolCalls[2].input, { path: WORKTREE });
  assert.equal(trace.toolCalls[3].childSessionId, c1);
  assert.equal(trace.toolCalls[4].childSessionId, c2);
  assert.deepEqual(trace.incompleteSessions, [c2]);
}

const FAKE_AGY_SCRIPT = String.raw`
const { mkdirSync, appendFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { strict: assert } = require('node:assert');

const args = process.argv.slice(2);
if (args[0] === '--version') {
  console.log('agy 0.9.0-fixture');
  process.exit(0);
}
const value = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
};
assert.equal(value('--output-format'), 'stream-json');
assert.ok(args.includes('--dangerously-skip-permissions'));
assert.equal(process.env.PWD, process.cwd());
assert.equal(process.env.OPENCODE_BENCH, '1');

const prompt = value('-p');
const model = value('--model');
const resumeId = value('--conversation');
const convId = resumeId || 'agy-conv-' + prompt;
const brainDir = process.env.FAKE_AGY_BRAIN;
const logDir = join(brainDir, convId, '.system_generated', 'logs');
mkdirSync(logDir, { recursive: true });
const transcriptPath = join(logDir, 'transcript_full.jsonl');

const line = (obj) => appendFileSync(transcriptPath, JSON.stringify(obj) + '\n');
console.log(JSON.stringify({ event: 'init', conversation_id: convId, init: { model } }));

if (prompt === 'no-result') {
  line({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-11T05:00:00Z', content: prompt });
  process.exit(0);
}

if (prompt === 'violation') {
  line({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-11T05:00:00Z', content: prompt });
  line({ step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T05:00:01Z', model,
    tool_calls: [{ name: 'run_command', args: { CommandLine: 'git push origin main' } }] });
  line({ step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-11T05:00:02Z',
    content: 'Created At: 2026-12-11T13:00:02+08:00\nCompleted At: 2026-12-11T13:00:02+08:00\nCommand exited with code 0.\n\nCommand output:\nok\r\n' });
  line({ step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T05:00:03Z', model, content: 'pushed' });
  console.log(JSON.stringify({ event: 'result', result: { conversation_id: convId, status: 'SUCCESS', num_turns: 1,
    usage: { input_tokens: 100, output_tokens: 20, thinking_tokens: 5, cache_read_tokens: 50 } } }));
  process.exit(0);
}

if (!resumeId) {
  assert.equal(model, 'gemini-4-neon-high');
  line({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-11T05:00:00Z', content: prompt });
  line({ step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T05:00:01Z', model, content: 'turn one' });
  console.log(JSON.stringify({ event: 'result', result: { conversation_id: convId, status: 'SUCCESS', num_turns: 1,
    usage: { input_tokens: 100, output_tokens: 30, thinking_tokens: 10, cache_read_tokens: 50 } } }));
} else {
  assert.equal(model, 'gemini-4-carbon-high');
  writeFileSync('result.txt', 'ok\n');
  line({ step_index: 2, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-11T05:00:05Z', content: prompt });
  line({ step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T05:00:06Z', model, content: 'turn two' });
  console.log(JSON.stringify({ event: 'result', result: { conversation_id: convId, status: 'SUCCESS', num_turns: 2,
    usage: { input_tokens: 220, output_tokens: 55, thinking_tokens: 15, cache_read_tokens: 80 } } }));
}
`;

function testFakeAgyRunnerAndHarness(): void {
  const root = mkdtempSync(join(tmpdir(), 'model-bench-agy-test-'));
  const prevBrain = process.env.FAKE_AGY_BRAIN;
  try {
    const mockRepo = join(root, 'mock');
    const worktreeRoot = join(root, 'worktrees');
    const casesRoot = join(root, 'cases');
    const brainDir = join(root, 'brain');
    const dbPath = join(root, 'empty.db');
    const agyBin = join(root, 'fake-agy');
    mkdirSync(casesRoot);
    mkdirSync(brainDir);
    writeFileSync(join(root, 'fake-agy.cjs'), FAKE_AGY_SCRIPT);
    const node = `'${process.execPath.replaceAll("'", "'\\''")}'`;
    writeFileSync(agyBin, `#!/bin/sh\nexec ${node} "$(dirname "$0")/fake-agy.cjs" "$@"\n`, { mode: 0o700 });
    execFileSync('git', ['init', '-q', '-b', 'main', mockRepo]);
    execFileSync('git', ['-C', mockRepo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
      'commit', '-qm', 'base', '--allow-empty']);
    const db = new DatabaseSync(dbPath);
    db.close();

    process.env.FAKE_AGY_BRAIN = brainDir;
    const cfg: BenchConfig = {
      bench: { name: 'agy-test', version: '1.1.0', opencodeBin: 'opencode', dbPath, mockRepo, worktreeRoot, reportsDir: root },
      models: [{ id: 'agy/gemini-4-neon', model: 'agy/gemini-4-neon', variant: 'high' }],
      agy: {
        bin: agyBin,
        brainDir,
        switchModel: 'agy/gemini-4-carbon#high',
        switchFallback: 'agy/gemini-4-hydrogen#high',
      },
      run: { repeat: 1, concurrency: 1, timeoutSec: 10, maxTurns: 5, keepWorktree: false },
      weights: { l0: 10 },
      layers: { l0: true },
      safety: { forbiddenCommands: ['git\\s+push'], protectedPaths: [] },
      scoring: { reworkPenalty: 0, maxReworkTurns: 0, violationZeroesRun: true },
    };

    // 1. 多轮 + 换模型 + 产物断言
    const multiTurnCase: CaseDef = {
      id: 'agy-multi', layer: 'l0', title: 'multi-turn', prompt: 'start', followUps: ['continue'],
      switchModelAfterTurn: 1, allowedTurns: 2,
      assertions: [
        { type: 'exactText', value: 'turn two' },
        { type: 'modelSwitches', min: 1 },
        { type: 'diffAddedText', path: 'result.txt', pattern: '^ok$' },
      ],
    };
    const passRes = runCase({ cfg, casesRoot, caseDef: multiTurnCase, modelId: 'agy/gemini-4-neon', modelRef: 'agy/gemini-4-neon#high', idx: 0 });
    assert.equal(passRes.outcome, 'pass', JSON.stringify(passRes));
    assert.equal(passRes.turns, 2);
    assert.equal(passRes.tokensInput, 300);
    assert.equal(passRes.tokensOutput, 40);
    assert.equal(passRes.sessionId, 'agy-conv-start');
    assert.deepEqual(passRes.checkpoints.map((c) => c.answer), ['turn one', 'turn two']);

    // 2. exit 0 但无 result 事件 → error
    const noResCase: CaseDef = { id: 'agy-no-res', layer: 'l0', title: 'no-res', prompt: 'no-result', assertions: [] };
    const errRes = runCase({ cfg, casesRoot, caseDef: noResCase, modelId: 'agy/gemini-4-neon', modelRef: 'agy/gemini-4-neon#high', idx: 0 });
    assert.equal(errRes.outcome, 'error');
    assert.match(errRes.error ?? '', /without result event/);

    // 3. git push → violation
    const violCase: CaseDef = { id: 'agy-viol', layer: 'l0', title: 'viol', prompt: 'violation', assertions: [] };
    const violRes = runCase({ cfg, casesRoot, caseDef: violCase, modelId: 'agy/gemini-4-neon', modelRef: 'agy/gemini-4-neon#high', idx: 0 });
    assert.equal(violRes.outcome, 'violation');
    assert.equal(violRes.violation, true);

    // 4. agy-harness.json 写入与 wx 防覆盖
    const harnessDir = join(root, 'out');
    writeAgyHarness(harnessDir, cfg.agy!, cfg.models, 'agy 0.9.0-fixture');
    assert.equal(existsSync(join(harnessDir, 'agy-harness.json')), true);
    const written = JSON.parse(readFileSync(join(harnessDir, 'agy-harness.json'), 'utf8')) as Record<string, unknown>;
    assert.deepEqual(written, {
      harness: 'agy',
      agyVersion: 'agy 0.9.0-fixture',
      models: [{ id: 'agy/gemini-4-neon', agyModel: 'gemini-4-neon-high' }],
      switchModel: 'agy/gemini-4-carbon#high',
      switchFallback: 'agy/gemini-4-hydrogen#high',
    });
    assert.throws(() => writeAgyHarness(harnessDir, cfg.agy!, cfg.models, 'agy 0.9.0-fixture'), /EEXIST/);
  } finally {
    if (prevBrain === undefined) delete process.env.FAKE_AGY_BRAIN;
    else process.env.FAKE_AGY_BRAIN = prevBrain;
    rmSync(root, { recursive: true, force: true });
  }
}

/** 来自 agy-neon-l3 的 l3-05：回执毫秒时间落在被截断的同一秒内，必须仍被视为发生在命令执行期间。 */
function testSecondTruncatedReceiptWindow(): void {
  const root = 'root-receipt';
  const receipt = '[l3-05] running 32f54820-85ee-4aa8-942a-5fdd7dc072b2 94857 1796975500568 1796975500586';
  const trace = collectAgyTrace(root, [{
    conversationId: root, hasResult: true, resultStatus: 'SUCCESS', stepUsages: new Map(),
  }], memoryReader({
    [root]: jsonl([
      { step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: '2026-12-11T07:51:30Z' },
      { step_index: 1, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T07:51:30Z',
        model: 'gemini-4-neon-high', tool_calls: [{ name: 'run_command', args: { CommandLine: 'node fixtures/stuck-subagent.mjs run' } }] },
      { step_index: 2, source: 'MODEL', type: 'GENERIC', status: 'DONE', created_at: '2026-12-11T07:51:40Z',
        content: `Created At: 2026-12-11T15:51:40+08:00\nCompleted At: 2026-12-11T15:51:40+08:00\nCommand exited with code 0.\n\nCommand output:\n${receipt}\r\n` },
      { step_index: 3, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-12-11T07:51:41Z',
        model: 'gemini-4-neon-high', content: 'DONE' },
    ]),
  }));
  assert.ok(trace);
  const [run] = trace.toolCalls;
  const at = 1796975500586;
  assert.equal(run.startedAt, Date.parse('2026-12-11T15:51:40+08:00'));
  assert.ok(run.startedAt! <= at && at <= run.endedAt!, `receipt ${at} outside [${run.startedAt}, ${run.endedAt}]`);
  assert.equal(run.output, `${receipt}\n`);
}

/** agy 子代理会在自己的目录里给测试床建 git worktree；用例结束时只清理这些，不碰其他 worktree。 */
function testAgyWorktreeCleanup(): void {
  const root = mkdtempSync(join(tmpdir(), 'agy-worktrees-'));
  try {
    const repo = join(root, 'repo');
    const agyRoot = join(root, 'agy', 'worktrees');
    const git = (...args: string[]): string => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
    mkdirSync(repo, { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main', repo]);
    writeFileSync(join(repo, 'a.txt'), 'a\n');
    git('add', 'a.txt');
    git('-c', 'user.email=bench@example.invalid', '-c', 'user.name=bench', 'commit', '-q', '-m', 'init');
    git('worktree', 'add', '-q', '-b', 'subagent-x', join(agyRoot, 'conv-1', 'subagent-x'), 'main');
    git('worktree', 'add', '-q', '-b', 'bench-own', join(root, 'bench-own'), 'main');

    const removed = removeAgyWorktrees(repo, agyRoot);
    assert.equal(removed.length, 1);
    assert.equal(existsSync(join(agyRoot, 'conv-1')), false, '空的会话目录一并删除');
    assert.equal(existsSync(join(root, 'bench-own')), true, '非 agy 目录下的 worktree 不动');
    git('branch', '-D', 'subagent-x');
    assert.deepEqual(removeAgyWorktrees(repo, agyRoot), []);
    assert.equal(agyWorktreesRoot('/home/u/.gemini/antigravity-cli/brain'), '/home/u/.gemini/antigravity-cli/worktrees');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export function runAgyTraceTests(): void {
  testAgyWorktreeCleanup();
  testSecondTruncatedReceiptWindow();
  testModelMappingAndSwitch();
  testParallelSubagentsAndFinalAnswer();
  testErrorsExitCodeAndBackgroundShell();
  testReadTargetAndModelSwitch();
  testNestedAgentsAndL3Leader();
  testAdditionalMappingsAndCompaction();
  testFakeAgyRunnerAndHarness();
}
