/**
 * 在既有正式榜上增补新跑出的模型。
 * 只读合并、按正式基线口径重算：正式基线不可改写，trial 不得伪装成 formal。
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import type { BenchConfig } from './config.ts';
import {
  digestOf, expectedSlots as protocolExpectedSlots, isRepairable, slotKey,
  type ModelIdentity, type ProtocolCase, type ProtocolLock,
} from './protocol.ts';
import { publicationScores, validateResults, type RunResults } from './protocol-results.ts';
import { validateRows } from './protocol-validate.ts';
import { scoreModel, type CaseResult, type ModelScore } from './score.ts';

export interface SlotIdentity {
  readonly modelId: string;
  readonly caseId: string;
  readonly repeatIndex: number;
}

export interface AgyHarnessModel {
  readonly id: string;
  readonly agyModel: string;
}

export interface AgyHarness {
  readonly harness: 'agy';
  readonly agyVersion: string;
  readonly models: readonly AgyHarnessModel[];
  readonly switchModel?: string;
  readonly switchFallback?: string;
}

export interface ExtensionPart {
  readonly run: RunResults;
  readonly agyHarness?: AgyHarness;
}

export type ExtensionPartInput = RunResults | ExtensionPart;

export const AGY_MODEL_PREFIX = 'agy/';
export const AGY_HARNESS_FILE = 'agy-harness.json';

const CONFIG_FILE = 'bench.config.jsonc';
const RUNNER_FILE = 'runners/lib/turn-run-process.ts';
/** git 2933662 给默认 process.env 增加可选 environment 参数，主基准行为不变，已审计为等价对。 */
const AUDITED_RUNNER_HASHES: ReadonlySet<string> = new Set([
  '79de186dd0dce283742b9a652d22d8ab85ed72aaa6fba79a8e15af3ade43f7cc',
  '54ade9ec7ed6cf575dd30ce0fe0031fc12b3d2de0c41cdcbb7a8e0ebfb272579',
]);

/**
 * agy 批次把执行层换成 Antigravity CLI，runner 侧的执行/CLI/协议文件随当前 HEAD 演进，
 * 因此不做全量 manifest.files 比对；但题库、夹具、评分标准与判分层代码必须与正式基线逐字节一致，
 * 保证 agy 轨迹经过完全相同的断言与计分逻辑。
 */
export const AGY_GRADING_PREFIXES = ['cases/', 'fixtures/', 'judges/'] as const;
export const AGY_GRADING_RUNNER_FILES = [
  'runners/lib/assert-artifacts.ts',
  'runners/lib/assert-auto-tag.ts',
  'runners/lib/assert-fanout.ts',
  'runners/lib/assert-l3-intervention.ts',
  'runners/lib/assert-l3-leader.ts',
  'runners/lib/assert-tool-order.ts',
  'runners/lib/assert-trajectory.ts',
  'runners/lib/l2-review-handoff.ts',
  'runners/lib/l2-test-report.ts',
  'runners/lib/net-diff.ts',
  'runners/lib/runner.ts',
  'runners/lib/scenario-delivery-service.ts',
  'runners/lib/scenario-delivery.ts',
  'runners/lib/scenario-evidence.ts',
  'runners/lib/scenario-grading.ts',
  'runners/lib/scenario-json.ts',
  'runners/lib/scenarios.ts',
  'runners/lib/score.ts',
  'runners/lib/trace-events.ts',
  'runners/lib/turn-run-fixtures.ts',
  'runners/lib/turn-run-worktree.ts',
  'runners/lib/worktree.ts',
] as const;

export function asExtensionPart(input: ExtensionPartInput): ExtensionPart {
  return 'run' in input ? input : { run: input };
}

/** part 的模型全部以 agy/ 开头视为 agy 批次；混用 agy 与非 agy 直接拒绝。 */
export function isAgyBatch(models: readonly ModelIdentity[]): boolean {
  const agyCount = models.filter(({ id }) => id.startsWith(AGY_MODEL_PREFIX)).length;
  if (agyCount > 0 && agyCount !== models.length) {
    throw new Error('增补来源不能混用 agy 与非 agy 模型');
  }
  return agyCount > 0;
}

export function parseAgyHarness(raw: unknown): AgyHarness {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`${AGY_HARNESS_FILE} 格式无效`);
  }
  const data = raw as Record<string, unknown>;
  if (data.harness !== 'agy') throw new Error(`${AGY_HARNESS_FILE} 的 harness 必须为 agy`);
  if (typeof data.agyVersion !== 'string' || data.agyVersion.trim() === '') {
    throw new Error(`${AGY_HARNESS_FILE} 缺少有效的 agyVersion`);
  }
  if (!Array.isArray(data.models) || data.models.length === 0) {
    throw new Error(`${AGY_HARNESS_FILE} 缺少有效的 models 列表`);
  }
  const seen = new Set<string>();
  const models: AgyHarnessModel[] = [];
  for (const entry of data.models) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`${AGY_HARNESS_FILE} models 条目格式无效`);
    }
    const { id, agyModel } = entry as Record<string, unknown>;
    if (typeof id !== 'string' || id.trim() === '' || typeof agyModel !== 'string' || agyModel.trim() === '') {
      throw new Error(`${AGY_HARNESS_FILE} models 条目缺少有效的 id 或 agyModel`);
    }
    if (seen.has(id)) throw new Error(`${AGY_HARNESS_FILE} models 包含重复 id: ${id}`);
    seen.add(id);
    models.push({ id, agyModel });
  }
  if (data.switchModel !== undefined && data.switchModel !== null && typeof data.switchModel !== 'string') {
    throw new Error(`${AGY_HARNESS_FILE} switchModel 格式无效`);
  }
  if (data.switchFallback !== undefined && data.switchFallback !== null && typeof data.switchFallback !== 'string') {
    throw new Error(`${AGY_HARNESS_FILE} switchFallback 格式无效`);
  }
  return {
    harness: 'agy',
    agyVersion: data.agyVersion,
    models,
    ...(typeof data.switchModel === 'string' ? { switchModel: data.switchModel } : {}),
    ...(typeof data.switchFallback === 'string' ? { switchFallback: data.switchFallback } : {}),
  };
}

export function readAgyHarness(dir: string): AgyHarness | undefined {
  const path = resolve(dir, AGY_HARNESS_FILE);
  if (!existsSync(path)) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`${AGY_HARNESS_FILE} JSON 解析失败: ${detail}`);
  }
  return parseAgyHarness(parsed);
}

export function assertAgyHarness(run: RunResults, agyHarness: AgyHarness | undefined): AgyHarness {
  if (agyHarness === undefined) throw new Error(`agy 增补来源缺少 ${AGY_HARNESS_FILE}`);
  const valid = parseAgyHarness(agyHarness);
  const covered = new Set(valid.models.map(({ id }) => id));
  const missing = run.protocol.models.map(({ id }) => id).filter((id) => !covered.has(id));
  if (missing.length > 0) throw new Error(`${AGY_HARNESS_FILE} 未覆盖全部模型: ${missing.join('、')}`);
  return valid;
}

function withoutComments(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutComments);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => key !== '//')
    .map(([key, entry]) => [key, withoutComments(entry)]));
}

/**
 * l3-08 的接棒组合。原组合的 OpenAI 订阅停用后，增补批次可改用登记过的替代组合；
 * l3-08 的判据只看切换后能否延续上下文，历史 72 次在不同接棒下全部通过，接棒能力不影响判分。
 */
export const ALTERNATE_HANDOFFS: readonly { readonly primary: string; readonly fallback: string }[] = [
  { primary: 'volc-c/deepseek-v4.1-flash#high', fallback: 'kiro/claude-sonnet-5-5#high' },
];

function assertApprovedHandoff(manifest: ProtocolManifest, reference: ProtocolManifest): void {
  const { handoff } = manifest;
  const approved = reference.handoff ? [reference.handoff, ...ALTERNATE_HANDOFFS] : [];
  if (!handoff || !approved.some(({ primary, fallback }) =>
    primary === handoff.primary && fallback === handoff.fallback)) {
    throw new Error('增补来源接棒映射不在登记名单内');
  }
}

/** 只比对评测口径语义：排除本地路径、候选名单与并发等调度字段；接棒组合另行按登记名单核对。 */
function semanticConfig(config: BenchConfig): unknown {
  const { run } = config;
  return withoutComments({
    bench: { name: config.bench.name, version: config.bench.version },
    run: {
      repeat: run.repeat,
      timeoutSec: run.timeoutSec,
      maxTurns: run.maxTurns,
      keepWorktree: run.keepWorktree,
      quotaFallback: run.quotaFallback,
    },
    weights: config.weights,
    layers: config.layers,
    safety: config.safety,
    scoring: config.scoring,
  });
}

/** bench.config.jsonc 走结构化语义比较，turn-run-process.ts 只放行已审计等价对。 */
function normalizedFiles(files: Readonly<Record<string, string>>): Record<string, string> {
  const normalized: Record<string, string> = {};
  for (const [path, hash] of Object.entries(files)) {
    if (path === CONFIG_FILE) continue;
    normalized[path] = path === RUNNER_FILE && AUDITED_RUNNER_HASHES.has(hash) ? '<audited>' : hash;
  }
  return normalized;
}

function rowKey(row: CaseResult): string {
  if (row.repeatIndex === undefined) throw new Error('结果缺少 repeatIndex');
  return slotKey(row.modelId, { caseId: row.caseId, repeatIndex: row.repeatIndex });
}

function declaredModelRef(model: ModelIdentity): string {
  return `${model.model}${model.variant === undefined ? '' : `#${model.variant}`}`;
}

/**
 * 配额回退只允许换供应商、保留同名同档，且必须带原始触发证据。
 * 判断只用声明主模型的供应商，绝不拿回退子模型供应商反推。
 */
function permittedQuotaFallback(
  row: CaseResult, declared: string, policy: BenchConfig['run']['quotaFallback'],
): boolean {
  if (row.actualModelRef === undefined || policy === undefined || !policy.from || !policy.to
    || policy.from === policy.to || !declared.startsWith(`${policy.from}/`)) return false;
  if (row.actualModelRef !== policy.to + declared.slice(policy.from.length)) return false;
  const evidence = row.quotaFallback;
  if (evidence?.reason !== 'subscription_quota_exhausted' || !evidence.code?.trim()) return false;
  const { trigger } = evidence;
  return trigger.modelRef.startsWith(`${policy.from}/`)
    && typeof trigger.sessionId === 'string' && trigger.sessionId.length > 0
    && Number.isSafeInteger(trigger.turn) && trigger.turn >= 1;
}

function assertCasesMatch(reference: readonly ProtocolCase[], subject: readonly ProtocolCase[]): void {
  const expected = new Map(reference.map((row) => [row.id, row]));
  for (const row of subject) {
    const known = expected.get(row.id);
    if (!known) throw new Error(`增补来源含正式基线外用例: ${row.id}`);
    if (digestOf(known) !== digestOf(row)) throw new Error(`用例声明与正式基线不一致: ${row.id}`);
  }
}

function isGradingAsset(path: string): boolean {
  return AGY_GRADING_PREFIXES.some((prefix) => path.startsWith(prefix));
}

function assertAgyGradingFiles(
  reference: Readonly<Record<string, string>>,
  subject: Readonly<Record<string, string>>,
): void {
  const refAssets = Object.keys(reference).filter(isGradingAsset).sort();
  const subAssets = Object.keys(subject).filter(isGradingAsset).sort();
  if (refAssets.length === 0) throw new Error('正式基线缺少判分资产条目');
  const refSet = new Set(refAssets);
  const subSet = new Set(subAssets);
  for (const path of refAssets) {
    if (!subSet.has(path)) throw new Error(`agy 增补来源缺少判分输入文件: ${path}`);
  }
  for (const path of subAssets) {
    if (!refSet.has(path)) throw new Error(`agy 增补来源含基线外判分输入文件: ${path}`);
  }
  for (const path of [...refAssets, ...AGY_GRADING_RUNNER_FILES]) {
    const expected = reference[path];
    const actual = subject[path];
    if (expected === undefined) throw new Error(`正式基线缺少判分输入文件: ${path}`);
    if (actual === undefined) throw new Error(`agy 增补来源缺少判分输入文件: ${path}`);
    if (actual !== expected) throw new Error(`agy 增补来源判分输入与正式基线不一致: ${path}`);
  }
}

interface SourceVersions {
  readonly opencode: string | undefined;
  readonly agyVersion: string | undefined;
}

interface VerifiedSource extends SourceVersions {
  readonly agy: boolean;
}

function assertSource(
  base: RunResults,
  part: ExtensionPart,
  runIds: Set<string>,
  versions: SourceVersions,
): VerifiedSource {
  const { run, agyHarness } = part;
  validateResults(run);
  const { manifest, runId, repair, models } = run.protocol;
  const agy = isAgyBatch(models);
  const harness = agy ? assertAgyHarness(run, agyHarness) : undefined;
  if (!agy && agyHarness !== undefined) throw new Error(`非 agy 增补来源不得附带 ${AGY_HARNESS_FILE}`);
  if (repair !== undefined || (run.repairs?.length ?? 0) > 0) throw new Error('增补来源不得含补槽');
  if (manifest.mode !== 'trial') throw new Error('增补来源必须是 trial 试跑');
  if (runIds.has(runId)) throw new Error(`增补来源 runId 重复: ${runId}`);
  if (run.meta.workers.some(({ status }) => status !== 'complete')) throw new Error('增补来源存在未完整 worker');
  if (run.results.some(({ outcome }) => isRepairable(outcome))) throw new Error('增补来源存在未解决故障，不可补选');
  const reference = base.protocol.manifest;
  if (manifest.repeat !== reference.repeat) throw new Error('增补来源重复次数与正式基线不一致');
  if (manifest.benchmarkVersion !== reference.benchmarkVersion) throw new Error('增补来源基准版本与正式基线不一致');
  if (manifest.platform !== reference.platform) throw new Error('增补来源平台与正式基线不一致');
  if (manifest.mockRepoCommit !== reference.mockRepoCommit) throw new Error('增补来源测试床与正式基线不一致');
  if (digestOf(manifest.weights) !== digestOf(reference.weights)) throw new Error('增补来源层权与正式基线不一致');
  assertApprovedHandoff(manifest, reference);
  if (manifest.suiteDigest !== reference.suiteDigest) throw new Error('增补来源题库摘要与正式基线不一致');
  if (agy) {
    assertAgyGradingFiles(reference.files, manifest.files);
  } else if (digestOf(normalizedFiles(manifest.files)) !== digestOf(normalizedFiles(reference.files))) {
    throw new Error('增补来源冻结输入与正式基线不一致');
  }
  if (digestOf(semanticConfig(run.config)) !== digestOf(semanticConfig(base.config))) {
    throw new Error('增补来源配置语义与正式基线不一致');
  }
  if (agy) {
    if (versions.agyVersion !== undefined && harness!.agyVersion !== versions.agyVersion) {
      throw new Error('增补来源之间 agy 版本不一致');
    }
  } else if (versions.opencode !== undefined && manifest.opencodeVersion !== versions.opencode) {
    throw new Error('增补来源之间 OpenCode 版本不一致');
  }
  assertCasesMatch(reference.cases, manifest.cases);
  return {
    agy,
    opencode: agy ? versions.opencode : manifest.opencodeVersion,
    agyVersion: agy ? harness!.agyVersion : versions.agyVersion,
  };
}

interface ExtensionSource {
  readonly models: readonly ModelIdentity[];
  readonly rows: readonly CaseResult[];
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 增补模型默认只收官方 id 的 high 档。agy 批次另外允许其他推理档位，但 id 必须带档位后缀
 * （如 agy/gemini-4-carbon-medium），让它在榜上作为独立一行出现，不会冒充 high 档成绩。
 */
function hasPublishableIdentity(model: ModelIdentity, agyBatch: boolean): boolean {
  if (model.variant === 'high' && model.id === model.model) return true;
  // 供应商不改版本号、只换快照时，用「官方 id-MMDD」区分同名模型的不同快照。
  if (model.variant === 'high' && new RegExp(`^${escapeRegExp(model.model)}-\\d{4}$`).test(model.id)) return true;
  return agyBatch && model.variant !== undefined && model.variant !== 'high'
    && /^[a-z]+$/.test(model.variant) && model.id === `${model.model}-${model.variant}`;
}

function collectSources(base: RunResults, inputs: readonly ExtensionPartInput[]): ExtensionSource {
  publicationScores(base);
  if (inputs.length === 0) throw new Error('缺少增补来源');
  const baseModels = new Set(base.protocol.models.map(({ id }) => id));
  const runIds = new Set<string>([base.protocol.runId]);
  const models = new Map<string, ModelIdentity>();
  const rows: CaseResult[] = [];
  const slots = new Set<string>();
  let versions: SourceVersions = { opencode: undefined, agyVersion: undefined };
  for (const input of inputs) {
    const part = asExtensionPart(input);
    const verified = assertSource(base, part, runIds, versions);
    versions = { opencode: verified.opencode, agyVersion: verified.agyVersion };
    const { run } = part;
    runIds.add(run.protocol.runId);
    const agyBatch = isAgyBatch(run.protocol.models);
    for (const model of run.protocol.models) {
      if (!hasPublishableIdentity(model, agyBatch)) throw new Error(`增补模型必须使用官方 high 档位: ${model.id}`);
      if (baseModels.has(model.id)) throw new Error(`增补模型与正式基线冲突: ${model.id}`);
      const seen = models.get(model.id);
      if (seen && digestOf(seen) !== digestOf(model)) throw new Error(`增补模型身份不一致: ${model.id}`);
      models.set(model.id, model);
    }
    const identities = new Map(run.protocol.models.map((model) => [model.id, model]));
    const declaredRefs = new Set([...identities.values()].map(declaredModelRef));
    for (const row of run.results) {
      const identity = identities.get(row.modelId);
      if (identity === undefined) throw new Error(`增补来源含未声明模型: ${row.modelId}`);
      const declared = declaredModelRef(identity);
      if (row.actualModelRef !== undefined && row.actualModelRef !== declared) {
        const trigger = row.quotaFallback?.trigger.modelRef;
        if (verified.agy || !permittedQuotaFallback(row, declared, run.config.run.quotaFallback)
          || trigger === undefined || !declaredRefs.has(trigger)) {
          throw new Error(`增补来源实际执行模型与声明不一致: ${declared} → ${row.actualModelRef}`);
        }
      }
      if (verified.agy && row.quotaFallback !== undefined) {
        throw new Error(`agy 增补来源不允许配额回退: ${declared}`);
      }
      const key = rowKey(row);
      if (slots.has(key)) throw new Error(`增补来源槽位重叠: ${key}`);
      slots.add(key);
      rows.push(row);
    }
  }
  return { models: [...models.values()], rows };
}

function extensionLock(base: RunResults, models: readonly ModelIdentity[]): ProtocolLock {
  return { manifest: base.protocol.manifest, digest: base.protocol.digest, models, runId: base.protocol.runId };
}

function expectedSlots(base: RunResults, models: readonly ModelIdentity[]): SlotIdentity[] {
  return protocolExpectedSlots(extensionLock(base, models));
}

function missingSlots(base: RunResults, source: ExtensionSource): SlotIdentity[] {
  const provided = new Set(source.rows.map(rowKey));
  return expectedSlots(base, source.models).filter((slot) => !provided.has(slotKey(slot.modelId, slot)));
}

/** 增补来源相对正式基线仍缺的槽位（每款模型需 33 题 × 3 次齐全）。 */
export function missingExtensionSlots(base: RunResults, parts: readonly ExtensionPartInput[]): SlotIdentity[] {
  return missingSlots(base, collectSources(base, parts));
}

/**
 * 把 29+4 这类互补 trial 按正式基线 33 题重算，产出可直接入榜的高档正式分数。
 * 违约模型整款剔除；正式基线本身与原始记录一律不改。
 */
export function extensionScores(base: RunResults, parts: readonly ExtensionPartInput[]): ModelScore[] {
  const source = collectSources(base, parts);
  const missing = missingSlots(base, source);
  if (missing.length > 0) throw new Error(`增补来源缺少 ${missing.length} 个协议槽位`);
  validateRows(extensionLock(base, source.models), [...source.rows]);
  const weights = { ...base.protocol.manifest.weights };
  const scores: ModelScore[] = [];
  for (const { id: modelId } of source.models) {
    const rows = source.rows.filter((row) => row.modelId === modelId);
    if (rows.some(({ outcome }) => outcome === 'violation')) continue;
    scores.push(scoreModel(modelId, rows, weights, true));
  }
  return scores;
}
