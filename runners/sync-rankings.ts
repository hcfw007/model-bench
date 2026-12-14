/** 正式 v1.1 成绩发布；v1.0 档案仅供读取。 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { extensionScores, missingExtensionSlots, readAgyHarness, type ExtensionPart } from './lib/ranking-extension.ts';
import {
  assertExtensionCompatible, assertSamePublication, extensionSources, formatMissingSlots, groupExtensionParts,
  hasPublishedExtension, parseRankingBlock, parseSyncArguments, publicationDate, publishRankingPatches, rankingBody,
  type MissingSlot, type PublishedFile, type RankingBodyInput, type RankingPatch,
} from './lib/ranking-provenance.ts';
import { verifyReleaseEvidence } from './lib/protocol-evidence.ts';
import { replaceRanking } from './lib/protocol-publish.ts';
import { publicationScores, type RunResults } from './lib/protocol-results.ts';
import { readRunResults } from './lib/report.ts';
import type { ModelScore } from './lib/score.ts';

const FILES = [
  { file: 'README.md', chinese: true, quote: true, suffix: '' },
  { file: 'README.en.md', chinese: false, quote: true, suffix: '' },
  { file: 'rankings/v1.1.md', chinese: true, quote: false, suffix: '\n\n总分按未舍入值排序，真同分并列。' },
] as const;

const args = parseSyncArguments(process.argv.slice(2));
const root = resolve(import.meta.dirname, '..');
const baseDir = resolve(root, args.directory);
const base = readRunResults(baseDir);
const baseScores = publicationScores(base);
verifyReleaseEvidence(base.protocol, args.evidenceDir ? resolve(root, args.evidenceDir) : resolve(baseDir, 'release-evidence'));

function readExtensionPart(dir: string): ExtensionPart {
  const run = readRunResults(dir);
  const agyHarness = readAgyHarness(dir);
  return agyHarness === undefined ? { run } : { run, agyHarness };
}

const partDirs = args.parts.map((part) => resolve(root, part));
if (partDirs.includes(baseDir)) throw new Error('扩榜来源不能与正式基线相同');
const parts = partDirs.map(readExtensionPart);
const sources = extensionSources(parts);
const date = publicationDate(base.meta.finishedAt, parts.map(({ run }) => run.meta.finishedAt));

const snapshots = FILES.map((spec) => ({ ...spec, source: readFileSync(resolve(root, spec.file), 'utf8') }));
// 扩榜须匹配已发布的基线；无扩榜来源时保留原有的正式榜发布入口。
if (parts.length > 0 || snapshots.some(({ source, quote }) => hasPublishedExtension(source, quote))) {
  const published: PublishedFile[] = snapshots.map(({ file, quote, source }) => ({
    file, ranking: parseRankingBlock(source, quote),
  }));
  const anchor = { digest: base.protocol.digest, modelIds: baseScores.map(({ modelId }) => modelId) };
  for (const entry of published) assertExtensionCompatible(entry.ranking, anchor, sources);
  assertSamePublication(published);
}
const groups = groupExtensionParts(parts);

const missing: MissingSlot[] = groups.flatMap((group) => missingExtensionSlots(base, group.parts));
if (missing.length > 0) {
  const report = formatMissingSlots(missing);
  if (!args.check) throw new Error(`${report}\n扩榜来源不完整，拒绝发布`);
  console.log(`${report}\n\n仅检查：来源不完整，未发布。`);
} else {
  publish(base, baseScores, groups, sources, date);
}

function publish(
  baseRun: RunResults,
  publishedScores: readonly ModelScore[],
  extensionGroups: ReturnType<typeof groupExtensionParts>,
  publishedSources: ReturnType<typeof extensionSources>,
  finishedDate: string,
): void {
  const additions = extensionGroups.flatMap((group) => extensionScores(baseRun, group.parts));
  const known = new Set(publishedSources.flatMap(({ modelIds }) => modelIds));
  const unknown = additions.map(({ modelId }) => modelId).filter((modelId) => !known.has(modelId));
  if (unknown.length > 0) throw new Error(`扩榜分数包含未知模型: ${unknown.join('、')}`);

  const scored = new Set(additions.map(({ modelId }) => modelId));
  const excluded = [...known].filter((modelId) => !scored.has(modelId)).sort();
  const merged = [...publishedScores, ...additions];
  if (new Set(merged.map(({ modelId }) => modelId)).size !== merged.length) {
    throw new Error('扩榜模型与基线模型重复，拒绝发布');
  }

  const input: RankingBodyInput = { digest: baseRun.protocol.digest,
    sources: publishedSources, scores: merged,
    count: baseRun.protocol.manifest.cases.length, date: finishedDate };
  const bodyOf = (chinese: boolean): string => rankingBody(input, chinese);
  const patches: RankingPatch[] = snapshots.map(({ file, chinese, quote, suffix, source }) => ({
    path: resolve(root, file), file, expected: source,
    contents: replaceRanking(source, `${bodyOf(chinese)}${suffix}`, quote),
  }));

  const summary = additions.length > 0
    ? `新增 ${additions.length} 款模型：${additions.map(({ modelId }) => `\`${modelId}\``).join('、')}`
    : '无新增模型，重放基线榜单';
  if (excluded.length > 0) console.log(`未入扩榜（无合格完整分）：${excluded.map((id) => `\`${id}\``).join('、')}`);

  if (args.check) {
    console.log(`${bodyOf(true)}\n\n仅检查：来源完整，${summary}（未写入）。`);
    return;
  }
  publishRankingPatches(patches);
  for (const { file } of patches) console.log(`updated: ${file}`);
  console.log(summary);
}
