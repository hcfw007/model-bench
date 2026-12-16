import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { BenchConfig } from '../lib/config.ts';
import {
  digestOf, expectedSlots, FORMAL_COUNTS, FORMAL_REPEAT, FORMAL_WEIGHTS, PROTOCOL_SCHEMA,
  type ModelIdentity, type ProtocolCase, type ProtocolLock, type ProtocolManifest,
} from '../lib/protocol.ts';
import type { RunResults } from '../lib/protocol-results.ts';
import {
  AGY_GRADING_RUNNER_FILES, AGY_HARNESS_FILE, ALTERNATE_HANDOFFS, extensionScores, missingExtensionSlots, readAgyHarness,
  type AgyHarness, type ExtensionPart, type SlotIdentity,
} from '../lib/ranking-extension.ts';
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
  const gradingRunners = Object.fromEntries(AGY_GRADING_RUNNER_FILES.map((path, index) => [
    path,
    `${index.toString(16).padStart(2, '0')}${'b'.repeat(62)}`,
  ]));
  return {
    'bench.config.jsonc': configHash,
    ...gradingRunners,
    'runners/lib/turn-run-process.ts': runnerHash,
    'runners/run-bench.ts': 'a'.repeat(64),
    'cases/l0-01.json': 'c'.repeat(64),
    'fixtures/sample.txt': 'd'.repeat(64),
    'judges/README.md': 'e'.repeat(64),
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
    { ...part4.protocol.manifest, handoff })]), /接棒映射不在登记名单内/);

  // 登记过的替代接棒可用，但配置必须与协议锁一致
  const [alternate] = ALTERNATE_HANDOFFS;
  const alternateConfig = { ...part4.config, run: { ...part4.config.run, switchModel: alternate.primary, switchFallback: alternate.fallback } };
  const alternatePart = withManifest({ ...part4, config: alternateConfig }, { ...part4.protocol.manifest, handoff: alternate });
  assert.equal(extensionScores(base, [part29, alternatePart]).length, 2);
  assert.throws(() => extensionScores(base, [part29, withManifest(part4, { ...part4.protocol.manifest, handoff: alternate })]),
    /接棒配置与锁定映射不一致/);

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

function agyHarnessFor(
  models: readonly string[],
  agyVersion = '1.5.28',
): AgyHarness {
  return {
    harness: 'agy',
    agyVersion,
    models: models.map((id) => ({ id, agyModel: id.slice('agy/'.length) })),
    switchModel: 'bench/primary#high',
    switchFallback: 'bench/fallback#high',
  };
}

function agyPart(
  cases: readonly ProtocolCase[],
  runId: string,
  options: TrialOptions & { readonly harness?: AgyHarness } = {},
): ExtensionPart {
  const models = options.models ?? ['agy/gemini-4-neon'];
  const fileHashes = options.fileHashes ?? {
    ...files('1'.repeat(64), '2'.repeat(64)),
    'runners/run-bench.ts': '3'.repeat(64),
    'runners/lib/agy/adapter.ts': '4'.repeat(64),
  };
  const run = trialPart(cases, runId, {
    ...options,
    models,
    opencodeVersion: options.opencodeVersion ?? 'opencode v2.5.1',
    config: options.config ?? makeConfig(models, '/agy-trial'),
    fileHashes,
  });
  return { run, agyHarness: options.harness ?? agyHarnessFor(models) };
}

function withModels(part: ExtensionPart, models: ProtocolLock['models']): ExtensionPart {
  return { ...part, run: { ...part.run, protocol: { ...part.run.protocol, models } } };
}

/** agy 批次可登记非 high 档，但 id 必须带档位后缀；opencode 批次仍只收 high。 */
function testAgyLowerEffort(): void {
  const base = baseRun();
  const id = 'agy/gemini-4-carbon-medium';
  const medium = withModels(agyPart(CASES, 'agy-medium', { models: [id] }),
    [{ id, model: 'agy/gemini-4-carbon', variant: 'medium' }]);
  assert.deepEqual(extensionScores(base, [medium]).map(({ modelId }) => modelId), [id]);

  const unsuffixed = withModels(agyPart(CASES, 'agy-medium-bare', { models: ['agy/gemini-4-carbon'] }),
    [{ id: 'agy/gemini-4-carbon', model: 'agy/gemini-4-carbon', variant: 'medium' }]);
  assert.throws(() => extensionScores(base, [unsuffixed]), /官方 high 档位/);

  // 同名模型换快照：id 为「官方 id-MMDD」、high 档即可入榜；日期格式不对仍拒绝
  const snapshotId = 'new/alpha-1214';
  const snapshotRun = trialPart(CASES, 'opencode-snapshot', { models: [snapshotId] });
  const snapshot = { ...snapshotRun, protocol: { ...snapshotRun.protocol,
    models: [{ id: snapshotId, model: 'new/alpha', variant: 'high' }] } };
  assert.deepEqual(extensionScores(base, [snapshot]).map(({ modelId }) => modelId), [snapshotId]);
  const badDateRun = trialPart(CASES, 'opencode-snapshot-bad', { models: ['new/alpha-12'] });
  const badDate = { ...badDateRun, protocol: { ...badDateRun.protocol,
    models: [{ id: 'new/alpha-12', model: 'new/alpha', variant: 'high' }] } };
  assert.throws(() => extensionScores(base, [badDate]), /官方 high 档位/);

  const opencodeMedium = trialPart(CASES, 'opencode-medium', { models: ['new/alpha-medium'] });
  const lowered = { ...opencodeMedium, protocol: { ...opencodeMedium.protocol,
    models: [{ id: 'new/alpha-medium', model: 'new/alpha', variant: 'medium' }] } };
  assert.throws(() => extensionScores(base, [lowered]), /官方 high 档位/);
}

function testAgyExtension(): void {
  testAgyLowerEffort();
  const base = baseRun();
  const fullAgy = agyPart(CASES, 'agy-full');
  assert.deepEqual(missingExtensionSlots(base, [fullAgy]), []);
  const scores = extensionScores(base, [fullAgy]);
  assert.deepEqual(scores.map(({ modelId }) => modelId), ['agy/gemini-4-neon']);
  assert.equal(scores[0].cases, 99);
  assert.equal(scores[0].total, 100);

  // 互补 agy 批次（29+4）允许不同 opencodeVersion，但同组 agyVersion 必须一致
  const agy29 = agyPart(PART29_CASES, 'agy-29', { opencodeVersion: 'opencode v2.5.1' });
  const agy4 = agyPart(PART4_CASES, 'agy-4', { opencodeVersion: 'opencode v2.5.2' });
  assert.equal(extensionScores(base, [agy29, agy4]).length, 1);
  assert.throws(() => extensionScores(base, [agy29, agyPart(PART4_CASES, 'agy-4b',
    { harness: agyHarnessFor(['agy/gemini-4-neon'], '1.5.29') })]), /agy 版本不一致/);

  // 判分子集任一文件哈希不同、缺失或多出 → 拒绝
  for (const path of [...AGY_GRADING_RUNNER_FILES, 'cases/l0-01.json', 'fixtures/sample.txt', 'judges/README.md']) {
    const tampered = { ...fullAgy.run.protocol.manifest.files, [path]: '9'.repeat(64) };
    assert.throws(() => extensionScores(base, [agyPart(CASES, 'agy-tampered', { fileHashes: tampered })]),
      /判分输入与正式基线不一致/, `修改 ${path} 必须拒绝`);
  }
  const missingRunner = { ...fullAgy.run.protocol.manifest.files };
  delete missingRunner['runners/lib/score.ts'];
  assert.throws(() => extensionScores(base, [agyPart(CASES, 'agy-miss-runner', { fileHashes: missingRunner })]),
    /缺少判分输入文件/);
  const missingAsset = { ...fullAgy.run.protocol.manifest.files };
  delete missingAsset['fixtures/sample.txt'];
  assert.throws(() => extensionScores(base, [agyPart(CASES, 'agy-miss-asset', { fileHashes: missingAsset })]),
    /缺少判分输入文件/);
  const extraAsset = { ...fullAgy.run.protocol.manifest.files, 'cases/extra.json': '8'.repeat(64) };
  assert.throws(() => extensionScores(base, [agyPart(CASES, 'agy-extra-asset', { fileHashes: extraAsset })]),
    /基线外判分输入文件/);

  // 缺 agy-harness.json 或字段不合法 → 拒绝
  assert.throws(() => extensionScores(base, [fullAgy.run]), /缺少 agy-harness\.json/);
  assert.throws(() => extensionScores(base, [{ run: fullAgy.run, agyHarness: { ...fullAgy.agyHarness!, agyVersion: '  ' } }]),
    /agyVersion/);
  assert.throws(() => extensionScores(base, [{ run: fullAgy.run, agyHarness: { ...fullAgy.agyHarness!, models: [{ id: 'agy/other', agyModel: 'other' }] } }]),
    /未覆盖全部模型/);

  // 混用 agy 与非 agy 模型 → 拒绝；非 agy 批次附带 agy-harness.json → 拒绝
  const mixed = trialPart(CASES, 'mixed', { models: ['agy/gemini-4-neon', 'new/alpha'] });
  assert.throws(() => extensionScores(base, [{ run: mixed, agyHarness: agyHarnessFor(['agy/gemini-4-neon']) }]),
    /混用 agy 与非 agy/);
  assert.throws(() => extensionScores(base, [{ run: trialPart(CASES, 'opencode-with-harness'), agyHarness: agyHarnessFor(NEW_MODELS) }]),
    /非 agy 增补来源不得附带/);

  // agy 不参与 opencodeVersion 比较，但 opencode 批次之间仍要比较
  const open29 = trialPart(PART29_CASES, 'open-29', { opencodeVersion: 'opencode v2.4.4' });
  const open4 = trialPart(PART4_CASES, 'open-4', { opencodeVersion: 'opencode v2.4.4' });
  assert.equal(extensionScores(base, [open29, fullAgy, open4]).length, 3);
  const open4Mismatch = trialPart(PART4_CASES, 'open-4-diff', { opencodeVersion: 'opencode v2.5.1' });
  assert.throws(() => extensionScores(base, [open29, fullAgy, open4Mismatch]), /OpenCode 版本不一致/);

  // agy 批次不做配额回退：即使配置了 quotaFallback 也拒绝 actualModelRef 漂移
  const agyPolicy = { from: 'agy', to: 'backup' };
  const policyBase = buildRun({ cases: CASES, models: BASE_MODELS, mode: 'formal', concurrency: 5,
    opencodeVersion: BASE_VERSION, runId: 'base-agy-policy', config: makeConfig(BASE_MODELS, '/bench', agyPolicy),
    fileHashes: files(OLD_RUNNER, 'f'.repeat(64)) });
  const agyWithPolicy = agyPart(CASES, 'agy-policy', { config: makeConfig(['agy/gemini-4-neon'], '/agy', agyPolicy) });
  const fallbackRun = applyFallback(agyWithPolicy.run, {
    slot: { modelId: 'agy/gemini-4-neon', caseId: 'l0-01', repeatIndex: 0 },
    actualModelRef: 'backup/gemini-4-neon#high',
    triggerModelRef: 'agy/gemini-4-neon#high',
  });
  assert.throws(() => extensionScores(policyBase, [{ run: fallbackRun, agyHarness: agyWithPolicy.agyHarness }]),
    /实际执行模型/);

  // readAgyHarness 目录读取校验
  const temp = mkdtempSync(join(tmpdir(), 'agy-harness-'));
  try {
    assert.equal(readAgyHarness(temp), undefined);
    writeFileSync(join(temp, AGY_HARNESS_FILE), JSON.stringify(agyHarnessFor(['agy/gemini-4-neon'])));
    assert.equal(readAgyHarness(temp)?.agyVersion, '1.5.28');
    writeFileSync(join(temp, AGY_HARNESS_FILE), '{bad json');
    assert.throws(() => readAgyHarness(temp), /JSON 解析失败/);
    writeFileSync(join(temp, AGY_HARNESS_FILE), JSON.stringify({ harness: 'other', agyVersion: '1.0', models: [{ id: 'agy/a', agyModel: 'a' }] }));
    assert.throws(() => readAgyHarness(temp), /harness 必须为 agy/);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export function runRankingExtensionTests(): void {
  testHappyPath();
  testCoverage();
  testSourceConsistency();
  testOutcomes();
  testActualModelFallback();
  testBaseGate();
  testAgyExtension();
}
