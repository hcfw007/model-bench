/**
 * v1.1 增量扩榜的发布元数据：来源标记、已发布区块解析、兼容性守卫与整批写入。
 * 只处理 Markdown 与来源信息；分数必须来自 ranking-extension 的精确计算。
 */
import { linkSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';

import { digestOf, sha256 } from './protocol.ts';
import type { RunResults } from './protocol-results.ts';
import { rankingTable, type RankingTableOptions } from './protocol-publish.ts';
import {
  AGY_HARNESS_FILE, asExtensionPart, assertAgyHarness, isAgyBatch,
  type ExtensionPart, type ExtensionPartInput,
} from './ranking-extension.ts';
import type { ModelScore } from './score.ts';

export interface ExtensionSource {
  readonly runId: string;
  readonly digest: string;
  readonly opencodeVersion: string;
  readonly modelIds: readonly string[];
  readonly harness?: 'agy';
  readonly harnessVersion?: string;
}

export interface PublishedRanking {
  readonly digest: string | undefined;
  readonly baseDigest: string | undefined;
  readonly sources: readonly ExtensionSource[];
  readonly modelIds: readonly string[];
}

export interface PublishedFile {
  readonly file: string;
  readonly ranking: PublishedRanking;
}

export interface MissingSlot {
  readonly modelId: string;
  readonly caseId: string;
  readonly repeatIndex: number;
}

export interface ExtensionGroup {
  readonly modelIds: readonly string[];
  readonly parts: readonly ExtensionPart[];
}

export interface SyncArguments {
  readonly directory: string;
  readonly evidenceDir: string | undefined;
  readonly parts: readonly string[];
  readonly check: boolean;
}

export interface RankingPatch {
  readonly path: string;
  readonly file: string;
  readonly contents: string;
  /** 生成补丁时读到的原文；写入前在锁内比对，防止覆盖并发改动 */
  readonly expected: string;
}

export interface RankingBodyInput {
  readonly digest: string;
  readonly sources: readonly ExtensionSource[];
  readonly scores: readonly ModelScore[];
  readonly count: number;
  readonly date: string;
}

const PROTOCOL_MARKER = /^<!-- PROTOCOL:v1\.1 ([a-f0-9]{64}) -->$/;
const BASE_MARKER = /^<!-- EXTENSION:v1\.1 base=([a-f0-9]{64}) -->$/;
const SOURCE_MARKER = '<!-- EXTENSION-SOURCE:';
const ROW = /^\| \d+ \| `([^`]+)`(?: [†‡])? \| \*\*\d+\.\d\*\* \|$/;
const HASH = /^[a-f0-9]{64}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function fail(message: string): never {
  throw new Error(message);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function sameSet(left: readonly string[], right: readonly string[]): boolean {
  const a = [...new Set(left)].sort(compareText);
  const b = [...new Set(right)].sort(compareText);
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function assertCondition(condition: unknown, message: string): asserts condition {
  if (!condition) fail(message);
}

function stripQuote(line: string): string {
  return line.startsWith('> ') ? line.slice(2) : line === '>' ? '' : line;
}

function rankingLines(source: string, quoted: boolean): string[] {
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = source.split(newline);
  const start = quoted ? '> <!-- RANKING:START -->' : '<!-- RANKING:START -->';
  const end = quoted ? '> <!-- RANKING:END -->' : '<!-- RANKING:END -->';
  const first = lines.indexOf(start);
  const last = lines.indexOf(end);
  assertCondition(first >= 0 && last > first && lines.lastIndexOf(start) === first && lines.lastIndexOf(end) === last,
    '榜单区块锚点缺失或重复');
  return (quoted ? lines.slice(first + 1, last).map(stripQuote) : lines.slice(first + 1, last));
}

function parseSource(line: string): ExtensionSource {
  const raw = JSON.parse(line.slice(SOURCE_MARKER.length, -' -->'.length)) as unknown;
  assertCondition(raw !== null && typeof raw === 'object' && !Array.isArray(raw), '扩榜来源标记无效');
  const payload = raw as Partial<ExtensionSource>;
  assertCondition(typeof payload.runId === 'string' && payload.runId !== ''
    && typeof payload.digest === 'string' && HASH.test(payload.digest)
    && typeof payload.opencodeVersion === 'string' && payload.opencodeVersion !== ''
    && Array.isArray(payload.modelIds) && payload.modelIds.length > 0
    && payload.modelIds.every((id) => typeof id === 'string' && id !== ''), '扩榜来源标记无效');
  const hasHarness = payload.harness !== undefined || payload.harnessVersion !== undefined;
  if (hasHarness) {
    assertCondition(payload.harness === 'agy'
      && typeof payload.harnessVersion === 'string' && payload.harnessVersion.trim() !== '',
    '扩榜来源标记无效');
  }
  return {
    runId: payload.runId,
    digest: payload.digest,
    opencodeVersion: payload.opencodeVersion,
    modelIds: [...payload.modelIds],
    ...(payload.harness !== undefined ? { harness: payload.harness, harnessVersion: payload.harnessVersion } : {}),
  };
}

export function parseRankingBlock(source: string, quoted: boolean): PublishedRanking {
  const lines = rankingLines(source, quoted);
  let digest: string | undefined;
  let baseDigest: string | undefined;
  const sources: ExtensionSource[] = [];
  const modelIds: string[] = [];
  for (const line of lines) {
    const protocol = PROTOCOL_MARKER.exec(line);
    if (protocol) {
      assertCondition(digest === undefined, '协议锚点重复');
      digest = protocol[1];
      continue;
    }
    const base = BASE_MARKER.exec(line);
    if (base) {
      assertCondition(baseDigest === undefined, '扩榜基线锚点重复');
      baseDigest = base[1];
      continue;
    }
    if (line.startsWith(SOURCE_MARKER) && line.endsWith(' -->')) {
      sources.push(parseSource(line));
      continue;
    }
    const row = ROW.exec(line);
    if (row) modelIds.push(recordedModelId(row[1]));
    else assertCondition(!/^\| \d+ \|/.test(line), `无法解析的榜单行: ${line}`);
  }
  assertCondition(digest !== undefined, '榜单区块缺少协议锚点');
  return { digest, baseDigest, sources, modelIds };
}

/** 只探测扩榜标记，不要求协议锚点：旧入口允许占位或另一正式基线的区块。 */
export function hasPublishedExtension(source: string, quoted: boolean): boolean {
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = source.split(newline);
  const start = quoted ? '> <!-- RANKING:START -->' : '<!-- RANKING:START -->';
  const end = quoted ? '> <!-- RANKING:END -->' : '<!-- RANKING:END -->';
  const first = lines.indexOf(start);
  const last = lines.indexOf(end);
  if (first < 0 || last <= first) return false;
  return lines.slice(first + 1, last).some((line) => {
    const text = quoted ? stripQuote(line) : line;
    return text.startsWith('<!-- EXTENSION:') || text.startsWith(SOURCE_MARKER);
  });
}

function runDate(value: string | undefined): string | undefined {
  const date = value?.slice(0, 10);
  return date !== undefined && DATE.test(date) ? date : undefined;
}

/** 榜单日期取正式基线与各有效扩榜来源中最新的完成日期。 */
export function publicationDate(baseFinishedAt: string | undefined, partFinishedAt: readonly (string | undefined)[]): string {
  const base = runDate(baseFinishedAt);
  assertCondition(base !== undefined, '无有效运行完成日期');
  const dates = [base, ...partFinishedAt.map(runDate).filter((date): date is string => date !== undefined)];
  return dates.sort(compareText).at(-1)!;
}

function assertIncomingSources(sources: readonly ExtensionSource[]): void {
  const runIds = new Set<string>();
  for (const source of sources) {
    assertCondition(!runIds.has(source.runId), `扩榜来源重复: ${source.runId}`);
    runIds.add(source.runId);
    assertCondition(HASH.test(source.digest), `扩榜来源摘要无效: ${source.runId}`);
    assertCondition(source.modelIds.length > 0, `扩榜来源没有模型: ${source.runId}`);
    assertCondition(new Set(source.modelIds).size === source.modelIds.length, `扩榜来源模型重复: ${source.runId}`);
    if (source.harness !== undefined || source.harnessVersion !== undefined) {
      assertCondition(source.harness === 'agy'
        && typeof source.harnessVersion === 'string' && source.harnessVersion.trim() !== '',
      `扩榜来源执行器信息无效: ${source.runId}`);
    }
  }
}

/** 已发布区块必须与正式基线同源，且不能丢来源、不能用同名模型覆盖别的批次。 */
export function assertExtensionCompatible(
  published: PublishedRanking,
  base: { readonly digest: string; readonly modelIds: readonly string[] },
  incoming: readonly ExtensionSource[],
): void {
  assertIncomingSources(incoming);
  assertCondition(published.digest !== undefined, '已发布榜单缺少协议锚点');
  assertCondition(published.digest === base.digest, '已发布榜单的基线协议不同，拒绝增量发布');
  assertCondition(published.sources.length === 0 || published.baseDigest !== undefined,
    '已发布榜单缺少扩榜基线锚点');
  assertCondition(published.sources.length > 0 || published.baseDigest === undefined,
    '已发布榜单有扩榜锚点但缺少来源');
  if (published.baseDigest !== undefined) {
    assertCondition(published.baseDigest === base.digest, '已发布榜单的扩榜基线锚点不同');
  }
  const sourceModels = new Set(published.sources.flatMap(({ modelIds }) => modelIds));
  assertCondition(published.modelIds.every((modelId) => base.modelIds.includes(modelId) || sourceModels.has(modelId)),
    '已发布榜单模型集与来源记录不一致');
  assertCondition(base.modelIds.every((modelId) => published.modelIds.includes(modelId)),
    '已发布榜单丢失基线模型');
  assertCondition(new Set(published.modelIds).size === published.modelIds.length, '已发布榜单模型重复');

  const incomingByRun = new Map(incoming.map((source) => [source.runId, source]));
  for (const source of published.sources) {
    const current = incomingByRun.get(source.runId);
    assertCondition(current !== undefined, `已发布扩榜来源遗失: ${source.runId}`);
    assertCondition(current.digest === source.digest, `已发布扩榜来源摘要变化: ${source.runId}`);
    assertCondition(sameSet(current.modelIds, source.modelIds), `已发布扩榜来源模型集变化: ${source.runId}`);
    assertCondition(current.harness === source.harness && current.harnessVersion === source.harnessVersion,
      `已发布扩榜来源执行器变化: ${source.runId}`);
  }
  // 来源记录保留各批全模型名单（含违约失格模型），新批次不得借换源重测同名模型。
  const publishedRuns = new Set(published.sources.map(({ runId }) => runId));
  const publishedModels = new Set(published.sources.flatMap(({ modelIds }) => modelIds));
  for (const source of incoming) {
    for (const modelId of source.modelIds) {
      assertCondition(!base.modelIds.includes(modelId), `扩榜不能覆盖基线已有模型: ${modelId}`);
      assertCondition(publishedRuns.has(source.runId) || !publishedModels.has(modelId),
        `同名模型已在另一批次发布: ${modelId}`);
    }
  }
}

export function assertSamePublication(files: readonly PublishedFile[]): void {
  const [first, ...rest] = files;
  if (first === undefined) return;
  const signature = JSON.stringify({ digest: first.ranking.digest, baseDigest: first.ranking.baseDigest,
    sources: first.ranking.sources, modelIds: [...first.ranking.modelIds].sort(compareText) });
  for (const { file, ranking } of rest) {
    const current = JSON.stringify({ digest: ranking.digest, baseDigest: ranking.baseDigest,
      sources: ranking.sources, modelIds: [...ranking.modelIds].sort(compareText) });
    assertCondition(current === signature, `榜单文件已发布状态不一致: ${file}`);
  }
}

function sortedModelIds(part: RunResults): string[] {
  return [...new Set(part.protocol.models.map(({ id }) => id))].sort(compareText);
}

/** 来源摘要覆盖题目声明与逐槽结果，防止同一 runId 下成绩被悄悄改写。 */
function sourceDigest(part: RunResults): string {
  return digestOf({ manifest: part.protocol.manifest, results: part.results });
}

export function extensionSources(inputs: readonly ExtensionPartInput[]): readonly ExtensionSource[] {
  const runIds = new Set<string>();
  return inputs.map((input) => {
    const { run, agyHarness } = asExtensionPart(input);
    const { runId, manifest, models } = run.protocol;
    assertCondition(!runIds.has(runId), `扩榜来源重复: ${runId}`);
    runIds.add(runId);
    const modelIds = sortedModelIds(run);
    assertCondition(modelIds.length > 0, `扩榜来源没有模型: ${runId}`);
    const agy = isAgyBatch(models);
    if (agy) {
      const harness = assertAgyHarness(run, agyHarness);
      return {
        runId,
        digest: sourceDigest(run),
        opencodeVersion: manifest.opencodeVersion,
        modelIds,
        harness: 'agy' as const,
        harnessVersion: harness.agyVersion,
      };
    }
    assertCondition(agyHarness === undefined, `非 agy 增补来源不得附带 ${AGY_HARNESS_FILE}`);
    return { runId, digest: sourceDigest(run),
      opencodeVersion: manifest.opencodeVersion, modelIds };
  }).sort((left, right) => compareText(left.runId, right.runId));
}

/** 同一模型集的可互补批次归为一组，分组之间模型不可重叠。 */
export function groupExtensionParts(inputs: readonly ExtensionPartInput[]): readonly ExtensionGroup[] {
  const groups = new Map<string, ExtensionPart[]>();
  for (const input of inputs) {
    const part = asExtensionPart(input);
    const modelIds = sortedModelIds(part.run);
    assertCondition(modelIds.length > 0, `扩榜来源没有模型: ${part.run.protocol.runId}`);
    const key = modelIds.join('\u0000');
    groups.set(key, [...(groups.get(key) ?? []), part]);
  }
  const owner = new Map<string, string>();
  for (const key of groups.keys()) {
    for (const modelId of key.split('\u0000')) {
      const previous = owner.get(modelId);
      assertCondition(previous === undefined, `扩榜分组模型重叠: ${modelId} (${previous}, ${key.replace(/\u0000/g, ',')})`);
      owner.set(modelId, key.replace(/\u0000/g, ','));
    }
  }
  return [...groups.entries()].sort(([left], [right]) => compareText(left, right))
    .map(([key, members]) => ({ modelIds: key.split('\u0000'), parts: members }));
}

export function sourceMarker(source: ExtensionSource): string {
  const payload = JSON.stringify({
    runId: source.runId,
    digest: source.digest,
    opencodeVersion: source.opencodeVersion,
    modelIds: [...source.modelIds],
    ...(source.harness !== undefined ? { harness: source.harness } : {}),
    ...(source.harnessVersion !== undefined ? { harnessVersion: source.harnessVersion } : {}),
  });
  return `${SOURCE_MARKER}${payload} -->`;
}

function agyTableOptions(
  sources: readonly ExtensionSource[],
  scores: readonly ModelScore[],
): RankingTableOptions {
  const scored = new Set(scores.map(({ modelId }) => modelId));
  const agyModelIds = new Set<string>();
  const versions = new Set<string>();
  for (const source of sources) {
    if (source.harness !== 'agy') continue;
    let present = false;
    for (const modelId of source.modelIds) {
      if (!scored.has(modelId)) continue;
      agyModelIds.add(modelId);
      present = true;
    }
    if (present) {
      assertCondition(typeof source.harnessVersion === 'string' && source.harnessVersion.trim() !== '',
        `agy 扩榜来源缺少版本号: ${source.runId}`);
      versions.add(source.harnessVersion);
    }
  }
  return agyModelIds.size === 0 ? {} : { agyModelIds, agyVersions: [...versions].sort(compareText) };
}

/**
 * 榜上显示名，只改显示，原始结果、来源标记与校验仍使用记录里的 ID。
 * - volc-a 与 volc-c 是同一火山方舟模型列表的两份订阅，榜上统一写作 volc/。
 * - 供应商在同一模型 ID 下换了快照时，给旧成绩补上快照日期，与新快照的行区分开。
 */
export const DISPLAY_MODEL_IDS: Readonly<Record<string, string>> = {
  'volc-a/glm-5.3': 'volc/glm-5.3',
  'volc-a/glm-5.3-flash': 'volc/glm-5.3-flash',
  'volc-a/kimi-k3.1-pro': 'volc/kimi-k3.1-pro',
  'volc-a/deepseek-v4.1-flash': 'volc/deepseek-v4.1-flash-1017',
  'volc-a/deepseek-v4.1-flash-economy': 'volc/deepseek-v4.1-flash-economy-1017',
  'volc-c/deepseek-v4.1-flash-1214': 'volc/deepseek-v4.1-flash-1214',
};

if (new Set(Object.values(DISPLAY_MODEL_IDS)).size !== Object.keys(DISPLAY_MODEL_IDS).length) {
  throw new Error('榜单显示名必须一一对应');
}

function recordedModelId(displayed: string): string {
  return Object.entries(DISPLAY_MODEL_IDS).find(([, shown]) => shown === displayed)?.[0] ?? displayed;
}

export function rankingBody(input: RankingBodyInput, chinese: boolean): string {
  const displayed = input.scores.map((score) => ({ ...score, modelId: DISPLAY_MODEL_IDS[score.modelId] ?? score.modelId }));
  const table = rankingTable(displayed, input.count, input.date, chinese, agyTableOptions(input.sources, input.scores));
  const anchors = input.sources.length === 0
    ? []
    : [`<!-- EXTENSION:v1.1 base=${input.digest} -->`, ...input.sources.map(sourceMarker)];
  return [`<!-- PROTOCOL:v1.1 ${input.digest} -->`, ...anchors, table].join('\n');
}

export function formatMissingSlots(missing: readonly MissingSlot[]): string {
  if (missing.length === 0) return '';
  const byModel = new Map<string, MissingSlot[]>();
  for (const slot of missing) byModel.set(slot.modelId, [...(byModel.get(slot.modelId) ?? []), slot]);
  const cases = new Set(missing.map(({ caseId }) => caseId));
  const lines = [`扩榜来源不完整：缺 ${missing.length} 个槽位，涉及 ${byModel.size} 款模型 / ${cases.size} 个用例`];
  for (const [modelId, slots] of [...byModel.entries()].sort(([left], [right]) => compareText(left, right))) {
    const ordered = [...slots].sort((left, right) => compareText(left.caseId, right.caseId)
      || left.repeatIndex - right.repeatIndex);
    const caseIds = [...new Set(ordered.map(({ caseId }) => caseId))];
    const slotsText = ordered.map(({ caseId, repeatIndex }) => `${caseId}#${repeatIndex}`).join('、');
    lines.push(`- \`${modelId}\`：缺 ${caseIds.length} 个用例（${caseIds.join('、')}），`
      + `${ordered.length} 个槽位（${slotsText}）`);
  }
  return lines.join('\n');
}

const USAGE = 'usage: node runners/sync-rankings.ts <formalRunDir> [--version v1.1] '
  + '[--evidence <evidenceDir>] [--part <partDir>]... [--check]';

export function parseSyncArguments(argv: readonly string[]): SyncArguments {
  const [directory, ...options] = argv;
  assertCondition(directory !== undefined && !directory.startsWith('--'), USAGE);
  let evidenceDir: string | undefined;
  let versionSeen = false;
  let check = false;
  const parts: string[] = [];
  for (let index = 0; index < options.length; index += 1) {
    const flag = options[index];
    if (flag === '--check') {
      assertCondition(!check, '--check 重复');
      check = true;
      continue;
    }
    const value = options[index + 1];
    assertCondition(value !== undefined && !value.startsWith('--'), `发布参数缺少取值: ${flag}`);
    index += 1;
    if (flag === '--part') parts.push(value);
    else if (flag === '--evidence') {
      assertCondition(evidenceDir === undefined, '--evidence 重复');
      evidenceDir = value;
    } else if (flag === '--version') {
      assertCondition(!versionSeen, '--version 重复');
      versionSeen = true;
      assertCondition(value === 'v1.1', '旧榜只读，发布版本只接受 v1.1');
    } else fail(`无效发布参数: ${flag}`);
  }
  return { directory, evidenceDir, parts, check };
}

function holderAlive(pidText: string): boolean {
  const pid = Number(pidText.trim());
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

const LOCK_ATTEMPTS = 3;
const INVALID_LOCK_GRACE_MS = 60_000;

/** 只在锁内容仍是刚读到的旧值时删除，避免误删别的进程刚建好的锁。 */
function removeStaleLock(path: string, seen: string): boolean {
  let current: string;
  try {
    current = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
    throw error;
  }
  if (current !== seen) return false;
  unlinkSync(path);
  return true;
}

function acquirePublishLock(root: string): () => void {
  const path = resolve(tmpdir(), `model-bench-rankings-${sha256(root).slice(0, 16)}.lock`);
  const content = String(process.pid);
  for (let attempt = 0; attempt < LOCK_ATTEMPTS; attempt += 1) {
    const temp = `${path}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(temp, content);
    try {
      linkSync(temp, path); // 原子创建且内容完整，不存在空锁窗口
      return () => rmSync(path, { force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    } finally {
      rmSync(temp, { force: true });
    }
    let seen: string;
    try {
      seen = readFileSync(path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    if (seen.trim() === '') {
      // 旧实现可能留下空锁；给正在创建的进程留出宽限期，过期才回收
      if (Date.now() - statSync(path).mtimeMs < INVALID_LOCK_GRACE_MS) {
        throw new Error('榜单发布锁状态异常，拒绝并发发布');
      }
    } else if (holderAlive(seen)) {
      throw new Error('另一发布进程正在写入榜单，拒绝并发发布');
    }
    if (!removeStaleLock(path, seen)) continue;
  }
  return fail('无法获取榜单发布锁');
}

/** 锁内先核对原文，再全部落临时文件后逐个替换；任一失败则回滚，避免只写一半。 */
export function publishRankingPatches(patches: readonly RankingPatch[]): void {
  if (patches.length === 0) return;
  const release = acquirePublishLock(dirname(patches[0].path));
  const temps = patches.map(({ path }) => `${path}.sync-${process.pid}.tmp`);
  try {
    const originals = patches.map((patch) => {
      const current = readFileSync(patch.path, 'utf8');
      assertCondition(current === patch.expected, `榜单文件已被其他改动覆盖，拒绝写入: ${patch.file}`);
      return current;
    });
    patches.forEach((patch, index) => writeFileSync(temps[index], patch.contents));
    try {
      patches.forEach(({ path }, index) => renameSync(temps[index], path));
    } catch (error) {
      patches.forEach(({ path }, index) => writeFileSync(path, originals[index]));
      throw error;
    }
  } finally {
    for (const temp of temps) rmSync(temp, { force: true });
    release();
  }
}
