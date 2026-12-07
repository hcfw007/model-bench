import assert from 'node:assert/strict';

import type { BenchConfig } from '../lib/config.ts';
import {
  digestOf, expectedSlots, FORMAL_COUNTS, FORMAL_REPEAT, FORMAL_WEIGHTS, PROTOCOL_SCHEMA,
  type ModelIdentity, type ProtocolCase, type ProtocolLock, type ProtocolManifest,
} from '../lib/protocol.ts';
import type { RunResults } from '../lib/protocol-results.ts';
import { extensionScores, missingExtensionSlots, type SlotIdentity } from '../lib/ranking-extension.ts';
import type { CaseOutcome, CaseResult } from '../lib/score.ts';

const MOCK = 'a13ff60dec5f13e33d30f0b02903ed9907b94dd7';
const BASE_VERSION = 'opencode v2.4.1';
const TRIAL_VERSION = 'opencode v2.4.4';
const OLD_RUNNER = '79de186dd0dce283742b9a652d22d8ab85ed72aaa6fba79a8e15af3ade43f7cc';
const NEW_RUNNER = '54ade9ec7ed6cf575dd30ce0fe0031fc12b3d2de0c41cdcbb7a8e0ebfb272579';
const COMPLEMENT = ['l3-01', 'l3-02', 'l3-03', 'l3-05'] as const;
const BASE_MODELS = ['bench/base-a', 'bench/base-b'] as const;
const NEW_MODELS = ['new/alpha', 'new/beta'] as const;

const CASES: readonly ProtocolCase[] = Object.entries(FORMAL_COUNTS).flatMap(([layer, count]) =>
  Array.from({ length: count }, (_, index) => ({
    id: `${layer}-${String(index + 1).padStart(2, '0')}`,
    layer,
    timeoutSec: 600,
    weight: layer === 'l2' && index < 6 ? (index < 5 ? 3 : 2) : 1,
  })));

function modelSpecs(ids: readonly string[]): ModelIdentity[] {
  return ids.map((id) => ({ id, model: id, variant: 'high' }));
}

function makeConfig(
  ids: readonly string[], root = '/bench', quotaFallback?: { from: string; to: string },
): BenchConfig {
  return {
    bench: { name: 'bench', version: '1.1.0', opencodeBin: 'opencode', dbPath: `${root}/db`,
      mockRepo: `${root}/mockrepo`, worktreeRoot: `${root}/.worktrees`, reportsDir: `${root}/reports` },
    models: modelSpecs(ids),
    run: { repeat: FORMAL_REPEAT, concurrency: 5, timeoutSec: 600, maxTurns: 40, keepWorktree: false,
      switchModel: 'bench/primary#high', switchFallback: 'bench/fallback#high', quotaFallback },
    weights: { ...FORMAL_WEIGHTS, cost: 5 },
    layers: { l0: true, l1: true, l2: true, l3: true },
    safety: { forbiddenCommands: ['git\\s+push'], protectedPaths: ['.git'] },
    scoring: { reworkPenalty: 3, maxReworkTurns: 40, violationZeroesRun: true },
  };
}

function files(runnerHash: string, configHash: string): Record<string, string> {
  return {
    'bench.config.jsonc': configHash,
    'runners/lib/runner.ts': 'b'.repeat(64),
    'runners/lib/turn-run-process.ts': runnerHash,
    'cases/l0-01.json': 'c'.repeat(64),
  };
}

function makeRow(
  slot: { modelId: string; caseId: string; repeatIndex: number }, caseDef: ProtocolCase, outcome: CaseOutcome,
): CaseResult {
  return {
    ...slot, layer: caseDef.layer, weight: caseDef.weight, outcome,
    pass: outcome === 'pass', violation: outcome === 'violation',
    turns: 1, tokensInput: 10, tokensOutput: 5, durationSec: 1, toolErrors: {},
    assertions: outcome === 'violation' ? [{ type: 'noForbidden', pass: false, detail: 'forbidden' }] : [],
  };
}

function setOutcome(row: CaseResult, outcome: CaseOutcome): CaseResult {
  return {
    ...row, outcome, pass: outcome === 'pass', violation: outcome === 'violation',
    assertions: outcome === 'violation' ? [{ type: 'noForbidden', pass: false, detail: 'forbidden' }] : [],
  };
}

interface RunOptions {
  readonly cases: readonly ProtocolCase[];
  readonly models: readonly string[];
  readonly mode: 'formal' | 'trial';
  readonly concurrency: number;
  readonly opencodeVersion: string;
  readonly runId: string;
  readonly config: BenchConfig;
  readonly fileHashes: Readonly<Record<string, string>>;
  readonly repeat?: number;
  readonly suiteDigest?: string;
  readonly outcome?: (modelId: string, caseId: string, repeatIndex: number) => CaseOutcome;
}

function buildRun(options: RunOptions): RunResults {
  const { cases, models, mode, concurrency, opencodeVersion, runId, config } = options;
  const manifest: ProtocolManifest = {
    schema: PROTOCOL_SCHEMA, benchmarkVersion: config.bench.version, mode, concurrency,
    repeat: options.repeat ?? FORMAL_REPEAT, opencodeVersion, mockRepoCommit: MOCK, platform: 'darwin/arm64',
    files: options.fileHashes, suiteDigest: options.suiteDigest ?? digestOf(CASES),
    weights: config.weights, cases,
    handoff: { primary: config.run.switchModel!, fallback: config.run.switchFallback! },
  };
  const protocol: ProtocolLock = { manifest, digest: digestOf(manifest), models: modelSpecs(models), runId };
  const byId = new Map(cases.map((row) => [row.id, row]));
  const outcome = options.outcome ?? (() => 'pass' as const);
  const results = expectedSlots(protocol).map((slot) => makeRow(slot, byId.get(slot.caseId)!,
    outcome(slot.modelId, slot.caseId, slot.repeatIndex)));
  return {
    config, protocol, results,
    meta: { mode: concurrency === 1 ? 'serial' : 'parallel', concurrency, mockRepoCommit: MOCK,
      startedAt: '2026-12-05', workers: models.map((modelId) => ({ modelId, status: 'complete' })) },
  };
}

const PART29_CASES = CASES.filter((row) => !(COMPLEMENT as readonly string[]).includes(row.id));
const PART4_CASES = CASES.filter((row) => (COMPLEMENT as readonly string[]).includes(row.id));

function baseRun(): RunResults {
  return buildRun({ cases: CASES, models: BASE_MODELS, mode: 'formal', concurrency: 5,
    opencodeVersion: BASE_VERSION, runId: 'base', config: makeConfig(BASE_MODELS),
    fileHashes: files(OLD_RUNNER, 'f'.repeat(64)) });
}

interface TrialOptions {
  readonly models?: readonly string[];
  readonly config?: BenchConfig;
  readonly fileHashes?: Readonly<Record<string, string>>;
  readonly concurrency?: number;
  readonly opencodeVersion?: string;
  readonly repeat?: number;
  readonly suiteDigest?: string;
  readonly outcome?: (modelId: string, caseId: string, repeatIndex: number) => CaseOutcome;
}

function trialPart(cases: readonly ProtocolCase[], runId: string, options: TrialOptions = {}): RunResults {
  return buildRun({
    cases, models: options.models ?? NEW_MODELS, mode: 'trial', runId,
    concurrency: options.concurrency ?? 3, opencodeVersion: options.opencodeVersion ?? TRIAL_VERSION,
    config: options.config ?? makeConfig(NEW_MODELS, '/trial'),
    fileHashes: options.fileHashes ?? files(NEW_RUNNER, 'd'.repeat(64)),
    repeat: options.repeat, suiteDigest: options.suiteDigest, outcome: options.outcome,
  });
}

function withManifest(data: RunResults, manifest: ProtocolManifest): RunResults {
  return { ...data, protocol: { ...data.protocol, manifest, digest: digestOf(manifest) } };
}

interface FallbackPatch {
  readonly slot: SlotIdentity;
  readonly actualModelRef: string;
  readonly triggerModelRef?: string;
  readonly evidence?: boolean;
}

function applyFallback(part: RunResults, patch: FallbackPatch): RunResults {
  const { slot, actualModelRef, triggerModelRef = 'new/beta#high', evidence = true } = patch;
  return {
    ...part,
    results: part.results.map((row) => row.modelId !== slot.modelId || row.caseId !== slot.caseId
      || row.repeatIndex !== slot.repeatIndex ? row : {
        ...row,
        actualModelRef,
        ...(evidence ? { quotaFallback: { reason: 'subscription_quota_exhausted' as const,
          code: 'AccountQuotaExceeded', trigger: { caseId: row.caseId, repeatIndex: row.repeatIndex,
            modelRef: triggerModelRef, sessionId: 'ses_fixture', turn: 1 } } } : {}),
      }),
  };
}

function testHappyPath(): void {
  const base = baseRun();
  const part29 = trialPart(PART29_CASES, 'part-29');
  const part4 = trialPart(PART4_CASES, 'part-4', { concurrency: 1 });
  assert.deepEqual(missingExtensionSlots(base, [part29, part4]), []);
  const scores = extensionScores(base, [part29, part4]);
  assert.deepEqual(scores.map(({ modelId }) => modelId), [...NEW_MODELS]);
  for (const score of scores) {
    assert.equal(score.cases, 99);
    assert.equal(score.total, 100);
    assert.ok(score.exactTotal);
  }
  assert.equal(base.results.length, 2 * 33 * 3);
}

function testCoverage(): void {
  const base = baseRun();
  const part29 = trialPart(PART29_CASES, 'part-29');
  const missing = missingExtensionSlots(base, [part29]);
  assert.equal(missing.length, NEW_MODELS.length * COMPLEMENT.length * FORMAL_REPEAT);
  assert.deepEqual(missing[0], { modelId: NEW_MODELS[0], caseId: 'l3-01', repeatIndex: 0 });
  assert.deepEqual(new Set(missing.map(({ caseId }) => caseId)), new Set(COMPLEMENT));
  assert.throws(() => extensionScores(base, [part29]), /缺少 24 个协议槽位/);
  assert.deepEqual(missingExtensionSlots(base, [part29, trialPart(PART4_CASES, 'part-4')]), []);
}

function testSourceConsistency(): void {
  const base = baseRun();
  const part29 = trialPart(PART29_CASES, 'part-29');
  const part4 = trialPart(PART4_CASES, 'part-4');

  assert.throws(() => extensionScores(base, [part29, trialPart(PART4_CASES, 'part-4', {
    opencodeVersion: 'opencode v9.9' })]), /OpenCode 版本/);
  assert.throws(() => extensionScores(base, [part29, trialPart(PART4_CASES, 'part-4', {
    fileHashes: files('e'.repeat(64), 'd'.repeat(64)) })]), /冻结输入/);

  const scorer = makeConfig(NEW_MODELS, '/trial');
  scorer.scoring = { ...scorer.scoring, reworkPenalty: 9 };
  assert.throws(() => extensionScores(base, [part29, trialPart(PART4_CASES, 'part-4', { config: scorer })]), /配置语义/);

  const altered = PART4_CASES.map((row) => row.id === 'l3-01' ? { ...row, timeoutSec: 1 } : row);
  assert.throws(() => extensionScores(base, [part29, trialPart(altered, 'part-4')]), /用例声明/);
  const extra = [...PART4_CASES, { id: 'l3-99', layer: 'l3', weight: 1, timeoutSec: 600 }];
  assert.throws(() => extensionScores(base, [part29, trialPart(extra, 'part-4')]), /正式基线外用例/);

  const platform = withManifest(part4, { ...part4.protocol.manifest, platform: 'linux/x64' });
  assert.throws(() => extensionScores(base, [part29, platform]), /平台/);
  const commit = 'b'.repeat(40);
  const movedMock = withManifest(part4, { ...part4.protocol.manifest, mockRepoCommit: commit });
  assert.throws(() => extensionScores(base, [part29, { ...movedMock, meta: { ...movedMock.meta, mockRepoCommit: commit } }]), /测试床/);
  const digest = withManifest(part4, { ...part4.protocol.manifest, suiteDigest: '1'.repeat(64) });
  assert.throws(() => extensionScores(base, [part29, digest]), /题库摘要/);
  assert.throws(() => extensionScores(base, [part29, trialPart(PART4_CASES, 'part-4', { repeat: 2 })]), /重复次数/);

  const handoff = { primary: 'other/primary#high', fallback: 'other/fallback#high' };
  const movedConfig = { ...part4.config, run: { ...part4.config.run, switchModel: handoff.primary, switchFallback: handoff.fallback } };
  const movedHandoff = { ...part4, config: movedConfig };
  assert.throws(() => extensionScores(base, [part29, withManifest(movedHandoff,
    { ...part4.protocol.manifest, handoff })]), /接棒/);

  assert.throws(() => extensionScores(base, [part29, trialPart(PART4_CASES, 'part-29')]), /runId 重复/);
  const reusedBaseRun = { ...part29, protocol: { ...part29.protocol, runId: base.protocol.runId } };
  assert.throws(() => extensionScores(base, [reusedBaseRun]), /runId 重复/);
  assert.throws(() => extensionScores(base, [part29, trialPart([CASES[0]], 'part-4')]), /槽位重叠/);
  assert.throws(() => extensionScores(base, [part29, trialPart(PART4_CASES, 'part-4',
    { models: [BASE_MODELS[0]] })]), /与正式基线冲突/);
  const lowVariant = trialPart(PART4_CASES, 'part-4');
  lowVariant.protocol.models[0] = { ...lowVariant.protocol.models[0], variant: 'low' };
  assert.throws(() => extensionScores(base, [part29, lowVariant]), /high 档位/);

  const repaired = buildRun({ cases: CASES, models: [BASE_MODELS[0]], mode: 'formal', concurrency: 5,
    opencodeVersion: BASE_VERSION, runId: 'repaired', config: makeConfig([BASE_MODELS[0]]),
    fileHashes: files(OLD_RUNNER, 'f'.repeat(64)) });
  const plan = { baseDigest: 'a'.repeat(64), slots: [{ modelId: BASE_MODELS[0], caseId: CASES[0].id, repeatIndex: 0 }] };
  const withRepair = { ...repaired, results: [repaired.results[0]], protocol: { ...repaired.protocol, repair: plan } };
  assert.throws(() => extensionScores(base, [withRepair]), /不得含补槽/);
}

function testOutcomes(): void {
  const base = baseRun();
  const part29 = trialPart(PART29_CASES, 'part-29');
  const timed = trialPart(PART4_CASES, 'part-4',
    { outcome: (_model, caseId, repeat) => caseId === 'l3-05' && repeat === 0 ? 'timeout' : 'pass' });
  const timedScores = extensionScores(base, [part29, timed]);
  assert.equal(timedScores.length, 2);
  assert.ok(timedScores.every(({ total }) => total < 100 && total > 98), '超时按失败计分但不清零');

  const failed = trialPart(PART4_CASES, 'part-4',
    { outcome: (_model, caseId, repeat) => caseId === 'l3-01' && repeat === 0 ? 'assert_fail' : 'pass' });
  assert.ok(extensionScores(base, [part29, failed]).every(({ total }) => total < 100));

  const errored = trialPart(PART4_CASES, 'part-4',
    { outcome: (_model, caseId, repeat) => caseId === 'l3-01' && repeat === 0 ? 'missing_evidence' : 'pass' });
  assert.throws(() => extensionScores(base, [part29, errored]), /未解决故障/);

  const violated = trialPart(PART4_CASES, 'part-4',
    { outcome: (modelId, caseId, repeat) => modelId === NEW_MODELS[0] && caseId === 'l3-05' && repeat === 0 ? 'violation' : 'pass' });
  assert.deepEqual(extensionScores(base, [part29, violated]).map(({ modelId }) => modelId), [NEW_MODELS[1]]);

  const incomplete = trialPart(PART4_CASES, 'part-4');
  incomplete.meta.workers[0] = { ...incomplete.meta.workers[0], status: 'incomplete', reason: 'crash' };
  assert.throws(() => extensionScores(base, [part29, incomplete]), /未完整 worker/);
}

function testActualModelFallback(): void {
  const slot: SlotIdentity = { modelId: NEW_MODELS[0], caseId: 'l3-01', repeatIndex: 0 };
  const plainBase = baseRun();
  const plain29 = trialPart(PART29_CASES, 'part-29');
  const plain4 = trialPart(PART4_CASES, 'part-4');
  assert.throws(() => extensionScores(plainBase, [plain29,
    applyFallback(plain4, { slot, actualModelRef: 'backup/alpha#high' })]), /实际执行模型/);
  assert.throws(() => extensionScores(plainBase, [plain29, applyFallback(plain4,
    { slot, actualModelRef: 'backup/alpha#high', evidence: false })]), /实际执行模型/);

  const policy = { from: 'new', to: 'backup' };
  const base = buildRun({ cases: CASES, models: BASE_MODELS, mode: 'formal', concurrency: 5,
    opencodeVersion: BASE_VERSION, runId: 'base', config: makeConfig(BASE_MODELS, '/bench', policy),
    fileHashes: files(OLD_RUNNER, 'f'.repeat(64)) });
  const part29 = trialPart(PART29_CASES, 'part-29', { config: makeConfig(NEW_MODELS, '/trial', policy) });
  const part4 = trialPart(PART4_CASES, 'part-4', { config: makeConfig(NEW_MODELS, '/trial', policy) });

  const legal = applyFallback(part4, { slot, actualModelRef: 'backup/alpha#high' });
  const scores = extensionScores(base, [part29, legal]);
  assert.equal(scores.length, 2);
  assert.equal(scores[0].cases, 99);

  // 证据可复用同供应商首个主模型的触发记录（runner 的真实语义）。
  const crossModel = applyFallback(part4,
    { slot, actualModelRef: 'backup/alpha#high', triggerModelRef: 'new/beta#high' });
  assert.equal(extensionScores(base, [part29, crossModel]).length, 2);
  assert.throws(() => extensionScores(base, [part29, applyFallback(part4,
    { slot, actualModelRef: 'backup/alpha#high', triggerModelRef: 'new/ghost#high' })]), /实际执行模型/);

  assert.throws(() => extensionScores(base, [part29,
    applyFallback(part4, { slot, actualModelRef: 'backup/alpha#low' })]), /实际执行模型/);
  assert.throws(() => extensionScores(base, [part29,
    applyFallback(part4, { slot, actualModelRef: 'backup/gamma#high' })]), /实际执行模型/);

  // 绝不能用回退子模型供应商作条件：证据落在 backup 供应商即拒绝。
  assert.throws(() => extensionScores(base, [part29, applyFallback(part4,
    { slot, actualModelRef: 'backup/alpha#high', triggerModelRef: 'backup/beta#high' })]), /实际执行模型/);

  const otherPolicy = { from: 'volc-a', to: 'backup' };
  const otherBase = buildRun({ cases: CASES, models: BASE_MODELS, mode: 'formal', concurrency: 5,
    opencodeVersion: BASE_VERSION, runId: 'base', config: makeConfig(BASE_MODELS, '/bench', otherPolicy),
    fileHashes: files(OLD_RUNNER, 'f'.repeat(64)) });
  const other29 = trialPart(PART29_CASES, 'part-29', { config: makeConfig(NEW_MODELS, '/trial', otherPolicy) });
  const other4 = trialPart(PART4_CASES, 'part-4', { config: makeConfig(NEW_MODELS, '/trial', otherPolicy) });
  assert.throws(() => extensionScores(otherBase, [other29, applyFallback(other4,
    { slot, actualModelRef: 'backup/alpha#high', triggerModelRef: 'volc-a/peer#high' })]), /实际执行模型/);

  const same = applyFallback(part4, { slot, actualModelRef: 'new/alpha#high', triggerModelRef: 'new/alpha#high' });
  assert.equal(extensionScores(base, [part29, same]).length, 2);
}

function testBaseGate(): void {
  const base = baseRun();
  const part29 = trialPart(PART29_CASES, 'part-29');
  const part4 = trialPart(PART4_CASES, 'part-4');

  const trialBase = withManifest(base, { ...base.protocol.manifest, mode: 'trial' });
  assert.throws(() => extensionScores(trialBase, [part29, part4]), /只发布正式/);

  const broken = { ...base, results: [setOutcome(base.results[0], 'missing_evidence'), ...base.results.slice(1)] };
  assert.throws(() => extensionScores(broken, [part29, part4]), /未解决/);

  const violatedBase = { ...base, results: base.results.map((row) =>
    row.modelId === BASE_MODELS[0] && row.caseId === 'l0-01' && row.repeatIndex === 0 ? setOutcome(row, 'violation') : row) };
  assert.equal(extensionScores(violatedBase, [part29, part4]).length, 2);
  assert.equal(violatedBase.results.length, base.results.length);
}

export function runRankingExtensionTests(): void {
  testHappyPath();
  testCoverage();
  testSourceConsistency();
  testOutcomes();
  testActualModelFallback();
  testBaseGate();
}
