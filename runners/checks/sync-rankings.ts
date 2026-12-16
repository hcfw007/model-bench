/** sync-rankings 增量发布：来源解析、兼容守卫、分组与整批写入。 */
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { digestOf, sha256, type ProtocolManifest } from '../lib/protocol.ts';
import { rankingTable, replaceRanking } from '../lib/protocol-publish.ts';
import type { RunResults } from '../lib/protocol-results.ts';
import type { AgyHarness } from '../lib/ranking-extension.ts';
import {
  assertExtensionCompatible, assertSamePublication, extensionSources, formatMissingSlots, groupExtensionParts,
  hasPublishedExtension, parseRankingBlock, parseSyncArguments, publicationDate, publishRankingPatches,
  rankingBody, sourceMarker, type ExtensionSource,
} from '../lib/ranking-provenance.ts';
import type { ModelScore } from '../lib/score.ts';

const DIGEST = 'a'.repeat(64);
const PART_DIGEST = 'b'.repeat(64);

function score(modelId: string, total: number): ModelScore {
  return { modelId, total, exactTotal: '1/1', layers: [], cases: 99, passed: 99,
    violations: 0, turns: 0, tokens: 0, durationSec: 0 };
}

function part(runId: string, modelIds: readonly string[], opencodeVersion = 'opencode v2.4.1'): RunResults {
  const manifest = { opencodeVersion } as ProtocolManifest;
  return { protocol: { manifest, digest: 'f'.repeat(64), runId,
    models: modelIds.map((id) => ({ id, model: id, variant: 'high' })) }, results: [] } as unknown as RunResults;
}

function quoted(body: string): string {
  return `> <!-- RANKING:START -->\n${body.split('\n').map((line) => line ? `> ${line}` : '>').join('\n')}\n> <!-- RANKING:END -->`;
}

function testParse(): void {
  const legacy = quoted(`<!-- PROTOCOL:v1.1 ${DIGEST} -->\n| # | 模型 | 总分 |
|---|---|---|
| 1 | \`bench/a\` | **90.0** |

33 个用例 · 2026-11-25`);
  const parsed = parseRankingBlock(legacy, true);
  assert.equal(parsed.digest, DIGEST);
  assert.deepEqual(parsed.modelIds, ['bench/a']);
  assert.deepEqual(parsed.sources, []);
  assert.equal(parsed.baseDigest, undefined);
  // 旧正式榜的可见 † 仅作历史兼容读取，不再产生
  assert.deepEqual(parseRankingBlock(quoted(`<!-- PROTOCOL:v1.1 ${DIGEST} -->\n| # | 模型 | 总分 |
|---|---|---|
| 1 | \`bench/a\` † | **90.0** |

33 个用例 · 2026-11-25`), true).modelIds, ['bench/a']);
  assert.throws(() => parseRankingBlock('> <!-- RANKING:START -->\n> <!-- RANKING:END -->', true), /协议锚点/);
  assert.throws(() => parseRankingBlock(quoted(`<!-- PROTOCOL:v1.1 ${DIGEST} -->\n| 3 | broken |`), true), /无法解析/);
}

function testRoundTrip(): void {
  const sources: ExtensionSource[] = [{ runId: 'run-2', digest: PART_DIGEST,
    opencodeVersion: 'opencode v2.4.2', modelIds: ['bench/b', 'bench/c'] }];
  const draft = { digest: DIGEST, sources,
    scores: [score('bench/a', 90), score('bench/b', 80), score('bench/c', 70)], count: 33, date: '2026-12-01' };
  const bodyZh = rankingBody(draft, true);
  const bodyEn = rankingBody(draft, false);
  const parsed = parseRankingBlock(quoted(bodyZh), true);
  assert.deepEqual(parsed.sources, sources);
  assert.equal(parsed.baseDigest, DIGEST);
  assert.deepEqual(parsed.modelIds, ['bench/a', 'bench/b', 'bench/c']);
  for (const body of [bodyZh, bodyEn]) {
    assert.match(body, /<!-- EXTENSION:v1\.1 base=/, '来源锚点不可见但必须保留');
    assert.match(body, /<!-- EXTENSION-SOURCE:/);
    assert.match(body, /"modelIds":\["bench\/b","bench\/c"\]/);
    assert.match(body, /"opencodeVersion":"opencode v2\.4\.2"/);
    assert.match(body, /\| \d+ \| `bench\/b` \| \*\*80\.0\*\* \|/, '榜单使用普通表格');
    assert.doesNotMatch(body, /[†‡]|扩榜说明|Incremental batches|以下名次来自增量批次/,
      '中英文渲染均不得出现可见扩榜说明、† 或 opencode 批次的 ‡');
    assert.deepEqual(parseRankingBlock(quoted(body), true).sources, sources, '中英文渲染都必须可核验来源');
  }
  assert.equal(rankingBody({ ...draft, sources: parsed.sources }, true), bodyZh, '同来源重复渲染必须幂等');

  const noSource = rankingBody({ ...draft, sources: [] }, true);
  const noSourceEn = rankingBody({ ...draft, sources: [] }, false);
  assert.equal(noSource, `<!-- PROTOCOL:v1.1 ${DIGEST} -->\n`
    + rankingTable(draft.scores, 33, '2026-12-01', true), '无扩榜时必须保持旧版输出');
  assert.equal(noSourceEn, `<!-- PROTOCOL:v1.1 ${DIGEST} -->\n`
    + rankingTable(draft.scores, 33, '2026-12-01', false), '英文无扩榜时必须保持旧版输出');
  for (const body of [noSource, noSourceEn]) {
    assert.doesNotMatch(body, /†|扩榜说明|Incremental batches/);
    const withoutSources = parseRankingBlock(quoted(body), true);
    assert.deepEqual(withoutSources.sources, []);
    assert.equal(withoutSources.baseDigest, undefined);
  }

  const replaced = replaceRanking(quoted('pending'), bodyZh, true);
  assert.equal(parseRankingBlock(replaced, true).digest, DIGEST);

  // 违约失格模型只从榜上消失，来源标记仍保留全名单
  const dropped: ExtensionSource[] = [{ runId: 'run-3', digest: PART_DIGEST,
    opencodeVersion: 'opencode v2.4.4', modelIds: ['bench/d', 'bench/e'] }];
  const droppedBody = rankingBody({ ...draft, sources: dropped }, true);
  assert.match(droppedBody, /"modelIds":\["bench\/d","bench\/e"\]/);
  assert.doesNotMatch(droppedBody, /†|无合格模型|未入榜/);
  assert.deepEqual(parseRankingBlock(quoted(droppedBody), true).sources, dropped);
}

function testGuards(): void {
  const base = { digest: DIGEST, modelIds: ['bench/a'] };
  const incoming: ExtensionSource[] = [{ runId: 'run-2', digest: PART_DIGEST,
    opencodeVersion: 'opencode v2.4.2', modelIds: ['bench/b'] }];
  const baseOnly = { digest: DIGEST, baseDigest: undefined, sources: [], modelIds: ['bench/a'] };
  assert.doesNotThrow(() => assertExtensionCompatible(baseOnly, base, incoming));
  assert.throws(() => assertExtensionCompatible({ ...baseOnly, digest: 'c'.repeat(64) }, base, incoming), /基线协议不同/);
  assert.throws(() => assertExtensionCompatible({ ...baseOnly, digest: undefined }, base, incoming), /协议锚点/);
  assert.throws(() => assertExtensionCompatible({ ...baseOnly, modelIds: ['bench/a', 'bench/b'] }, base, incoming), /模型集/);
  assert.throws(() => assertExtensionCompatible(baseOnly, base, [{ ...incoming[0], modelIds: ['bench/a'] }]), /基线已有模型/);
  assert.throws(() => assertExtensionCompatible(baseOnly, base,
    [incoming[0], { ...incoming[0] }]), /来源重复/);

  const published: typeof baseOnly = { digest: DIGEST, baseDigest: DIGEST, sources: [incoming[0]],
    modelIds: ['bench/a', 'bench/b'] };
  assert.doesNotThrow(() => assertExtensionCompatible(published, base, incoming));
  assert.throws(() => assertExtensionCompatible(published, base,
    [{ ...incoming[0], modelIds: ['bench/b', 'bench/c'] }]), /模型集变化/);
  assert.throws(() => assertExtensionCompatible(published, base, []), /遗失/);
  assert.throws(() => assertExtensionCompatible(published, base, [{ ...incoming[0], digest: 'd'.repeat(64) }]), /摘要变化/);
  assert.throws(() => assertExtensionCompatible(published, base,
    [{ ...incoming[0], modelIds: ['bench/c'] }]), /模型集变化/);
  assert.throws(() => assertExtensionCompatible({ ...published, modelIds: ['bench/b'] }, base, incoming),
    /丢失基线模型/);
  assert.throws(() => assertExtensionCompatible({ ...published, modelIds: ['bench/a', 'bench/x'] }, base, incoming),
    /模型集/);
  const second: ExtensionSource = { runId: 'run-3', digest: PART_DIGEST,
    opencodeVersion: 'opencode v2.4.2', modelIds: ['bench/b'] };
  assert.throws(() => assertExtensionCompatible(published, base, [incoming[0], second]), /另一批次/);

  // 违约失格模型虽不在榜上，其来源仍占位，后续换源重测必须拒绝
  const excluded: ExtensionSource = { runId: 'run-4', digest: PART_DIGEST,
    opencodeVersion: 'opencode v2.4.2', modelIds: ['bench/b', 'bench/c'] };
  const partial = { digest: DIGEST, baseDigest: DIGEST, sources: [excluded], modelIds: ['bench/a', 'bench/b'] };
  assert.doesNotThrow(() => assertExtensionCompatible(partial, base, [excluded]));
  assert.throws(() => assertExtensionCompatible(partial, base, [excluded,
    { ...incoming[0], runId: 'run-5', modelIds: ['bench/c'] }]), /另一批次/);

  // 互补批次可以共同持有一个模型，重跑同一组必须继续通过
  const split = [{ ...incoming[0], runId: 'run-1', modelIds: ['bench/b'] },
    { ...incoming[0], runId: 'run-2', modelIds: ['bench/b'] }];
  const splitPublished = { digest: DIGEST, baseDigest: DIGEST, sources: split,
    modelIds: ['bench/a', 'bench/b'] };
  assert.doesNotThrow(() => assertExtensionCompatible(splitPublished, base, split));

  assert.doesNotThrow(() => assertSamePublication([
    { file: 'README.md', ranking: published }, { file: 'README.en.md', ranking: published }]));
  assert.throws(() => assertSamePublication([{ file: 'README.md', ranking: published },
    { file: 'README.en.md', ranking: { ...published, modelIds: ['bench/a'] } }]), /不一致/);
}

function testGrouping(): void {
  const first = part('run-1', ['bench/b', 'bench/c']);
  const complement = part('run-2', ['bench/c', 'bench/b']);
  const other = part('run-3', ['bench/d']);
  const groups = groupExtensionParts([other, first, complement]);
  assert.deepEqual(groups.map(({ modelIds }) => modelIds), [['bench/b', 'bench/c'], ['bench/d']]);
  assert.deepEqual(groups[0].parts.map(({ run }) => run.protocol.runId).sort(), ['run-1', 'run-2']);
  assert.throws(() => groupExtensionParts([first, part('run-4', ['bench/c', 'bench/d'])]), /分组模型重叠/);
  assert.throws(() => groupExtensionParts([part('run-5', [])]), /没有模型/);

  const source = extensionSources([first])[0];
  assert.equal(source.digest, digestOf({ manifest: first.protocol.manifest, results: first.results }));
  assert.deepEqual(extensionSources([complement, first]).map(({ runId }) => runId), ['run-1', 'run-2']);
  assert.throws(() => extensionSources([first, first]), /来源重复/);
}

function testArguments(): void {
  assert.deepEqual(parseSyncArguments(['reports/base', '--part', 'reports/p1', '--part', 'reports/p2',
    '--version', 'v1.1', '--evidence', 'reports/ev', '--check']),
  { directory: 'reports/base', evidenceDir: 'reports/ev', parts: ['reports/p1', 'reports/p2'], check: true });
  assert.deepEqual(parseSyncArguments(['reports/base']),
    { directory: 'reports/base', evidenceDir: undefined, parts: [], check: false });
  for (const argv of [[], ['--check'], ['reports/base', '--evidence', 'a', '--evidence', 'b'],
    ['reports/base', '--version', 'v1.0'], ['reports/base', '--mode', 'trial'],
    ['reports/base', '--part'], ['reports/base', '--check', '--check']]) {
    assert.throws(() => parseSyncArguments(argv));
  }
}

function testMissing(): void {
  const report = formatMissingSlots([
    { modelId: 'bench/b', caseId: 'l2-02', repeatIndex: 1 },
    { modelId: 'bench/a', caseId: 'l0-01', repeatIndex: 2 },
    { modelId: 'bench/a', caseId: 'l0-01', repeatIndex: 0 },
  ]);
  assert.match(report, /缺 3 个槽位，涉及 2 款模型 \/ 2 个用例/);
  assert.match(report, /`bench\/a`：缺 1 个用例（l0-01），2 个槽位（l0-01#0、l0-01#2）/);
  assert.match(report, /`bench\/b`：缺 1 个用例（l2-02），1 个槽位（l2-02#1）/);
  assert.equal(formatMissingSlots([]), '');
}

function testAtomicWrite(): void {
  const directory = mkdtempSync(join(tmpdir(), 'sync-rankings-'));
  const first = join(directory, 'README.md');
  const second = join(directory, 'v1.1.md');
  const missing = join(directory, 'missing.md');
  const lock = join(tmpdir(), `model-bench-rankings-${sha256(directory).slice(0, 16)}.lock`);
  writeFileSync(first, 'old-1\n');
  writeFileSync(second, 'old-2\n');
  try {
    publishRankingPatches([{ path: first, file: 'README.md', contents: 'new-1\n', expected: 'old-1\n' },
      { path: second, file: 'v1.1.md', contents: 'new-2\n', expected: 'old-2\n' }]);
    assert.equal(readFileSync(first, 'utf8'), 'new-1\n');
    assert.equal(readFileSync(second, 'utf8'), 'new-2\n');
    assert.deepEqual(readdirSync(directory).sort(), ['README.md', 'v1.1.md'], '临时文件必须清理');

    // 快照 TOCTOU：原文已变时必须拒绝，且不得写入
    assert.throws(() => publishRankingPatches([{ path: first, file: 'README.md', contents: 'stale\n',
      expected: 'old-1\n' }]), /已被其他改动覆盖/);
    assert.equal(readFileSync(first, 'utf8'), 'new-1\n', '原文变化时不得写入');

    // 读取失败也要释放锁
    assert.throws(() => publishRankingPatches([{ path: missing, file: 'missing.md', contents: 'x\n',
      expected: 'x\n' }]));
    publishRankingPatches([{ path: first, file: 'README.md', contents: 'new-3\n', expected: 'new-1\n' }]);
    assert.equal(readFileSync(first, 'utf8'), 'new-3\n', '读取失败后锁必须已释放');

    writeFileSync(lock, String(process.pid));
    try {
      assert.throws(() => publishRankingPatches([{ path: first, file: 'README.md', contents: 'x\n',
        expected: 'new-3\n' }]), /拒绝并发发布/);
    } finally {
      rmSync(lock, { force: true });
    }
    assert.equal(readFileSync(first, 'utf8'), 'new-3\n', '并发拒绝时不得写入');

    // 空锁：刚创建时拒绝，过期后可回收
    writeFileSync(lock, '');
    try {
      assert.throws(() => publishRankingPatches([{ path: first, file: 'README.md', contents: 'x\n',
        expected: 'new-3\n' }]), /锁状态异常/);
      utimesSync(lock, new Date(0), new Date(0));
      publishRankingPatches([{ path: first, file: 'README.md', contents: 'new-4\n', expected: 'new-3\n' }]);
      assert.equal(readFileSync(first, 'utf8'), 'new-4\n', '过期空锁必须可回收');
    } finally {
      rmSync(lock, { force: true });
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function testLegacyEntry(): void {
  assert.equal(hasPublishedExtension(quoted('pending'), true), false);
  assert.equal(hasPublishedExtension(quoted(`<!-- PROTOCOL:v1.1 ${DIGEST} -->\n| 1 | \`a\` | **1.0** |`), true), false);
  assert.equal(hasPublishedExtension('<!-- RANKING:START -->\n<!-- EXTENSION:v1.1 base='
    + `${DIGEST} -->\n<!-- RANKING:END -->`, false), true);
  assert.equal(hasPublishedExtension('<!-- RANKING:START -->\n<!-- EXTENSION-SOURCE:{} -->\n'
    + '<!-- RANKING:END -->', false), true);
  assert.equal(hasPublishedExtension('no anchors', false), false);

  assert.equal(publicationDate('2026-11-25T01:43:18.902Z', []), '2026-11-25');
  assert.equal(publicationDate('2026-11-25T01:43:18.902Z', ['2026-12-07T07:28:56.271Z', undefined]), '2026-12-07');
  assert.equal(publicationDate('2026-11-25T01:43:18.902Z', ['2026-10-01T00:00:00.000Z']), '2026-11-25');
  assert.throws(() => publicationDate(undefined, ['2026-12-07T07:28:56.271Z']), /完成日期/);
  assert.throws(() => publicationDate('not-a-date', []), /完成日期/);
}

function testAgyProvenance(): void {
  const opencodeSource: ExtensionSource = {
    runId: 'run-open',
    digest: PART_DIGEST,
    opencodeVersion: 'opencode v2.4.4',
    modelIds: ['opencode-go/glm-5.4'],
  };
  assert.equal(
    sourceMarker(opencodeSource),
    `<!-- EXTENSION-SOURCE:{"runId":"run-open","digest":"${PART_DIGEST}","opencodeVersion":"opencode v2.4.4","modelIds":["opencode-go/glm-5.4"]} -->`,
    'opencode 批次的 EXTENSION-SOURCE 标记必须保持字节不变',
  );

  const agySource: ExtensionSource = {
    runId: 'run-agy',
    digest: 'c'.repeat(64),
    opencodeVersion: 'opencode v2.5.1',
    modelIds: ['agy/gemini-4-neon'],
    harness: 'agy',
    harnessVersion: '1.5.28',
  };
  const agyMarker = sourceMarker(agySource);
  assert.equal(
    agyMarker,
    `<!-- EXTENSION-SOURCE:{"runId":"run-agy","digest":"${'c'.repeat(64)}","opencodeVersion":"opencode v2.5.1","modelIds":["agy/gemini-4-neon"],"harness":"agy","harnessVersion":"1.5.28"} -->`,
  );

  // extensionSources 支持 agy 批次并校验 harness
  const agyHarness: AgyHarness = {
    harness: 'agy',
    agyVersion: '1.5.28',
    models: [{ id: 'agy/gemini-4-neon', agyModel: 'gemini-4-neon' }],
  };
  const openPart = part('run-open', ['opencode-go/glm-5.4'], 'opencode v2.4.4');
  const agyRun = part('run-agy', ['agy/gemini-4-neon'], 'opencode v2.5.1');
  const extracted = extensionSources([openPart, { run: agyRun, agyHarness }]);
  assert.equal(extracted.length, 2);
  assert.equal(extracted[0].harness, 'agy');
  assert.equal(extracted[0].harnessVersion, '1.5.28');
  assert.equal('harness' in extracted[1], false);
  assert.equal('harnessVersion' in extracted[1], false);
  assert.throws(() => extensionSources([agyRun]), /缺少 agy-harness\.json/);
  assert.throws(() => extensionSources([part('run-mix', ['agy/a', 'opencode-go/b'])]), /混用 agy 与非 agy/);
  assert.throws(() => extensionSources([{ run: openPart, agyHarness }]), /非 agy/);

  // 渲染 ‡ 与中英文脚注；非 agy 行不得出现 ‡ 或 †
  const draft = {
    digest: DIGEST,
    sources: [opencodeSource, agySource],
    scores: [
      { ...score('agy/gemini-4-neon', 88), exactTotal: '88/100' },
      { ...score('bench/a', 86), exactTotal: '86/100' },
      { ...score('opencode-go/glm-5.4', 77.5), exactTotal: '775/1000' },
    ],
    count: 33,
    date: '2026-12-11',
  };
  const bodyZh = rankingBody(draft, true);
  const bodyEn = rankingBody(draft, false);
  assert.match(bodyZh, /^\| 1 \| `agy\/gemini-4-neon` ‡ \| \*\*88\.0\*\* \|$/m);
  assert.match(bodyZh, /^\| 2 \| `bench\/a` \| \*\*86\.0\*\* \|$/m);
  assert.match(bodyZh, /^\| 3 \| `opencode-go\/glm-5\.4` \| \*\*77\.5\*\* \|$/m);
  assert.doesNotMatch(bodyZh, /†/);
  assert.match(bodyZh, /33 个用例 · 2026-12-11\n\n‡ 用 Antigravity CLI（agy 1\.5\.28）执行，不是 opencode；工具调用、子代理与换模型轨迹从 agy 会话记录映射成同一格式，按相同断言判分。$/);
  assert.match(bodyEn, /^\| 1 \| `agy\/gemini-4-neon` ‡ \| \*\*88\.0\*\* \|$/m);
  assert.match(bodyEn, /33 cases · 2026-12-11\n\n‡ Run with the Antigravity CLI \(agy 1\.5\.28\) instead of opencode; tool calls, subagents and model switches are mapped from agy transcripts and graded with the same assertions\.$/);
  assert.doesNotMatch(bodyEn, /†/);

  // 已发布区块（含 ‡ 行与脚注）回读与幂等重放；v1.1.md 附带尾注也可回读
  const parsedZh = parseRankingBlock(quoted(bodyZh), true);
  const parsedEn = parseRankingBlock(quoted(bodyEn), true);
  const parsedFlat = parseRankingBlock(`<!-- RANKING:START -->\n${bodyZh}\n\n总分按未舍入值排序，真同分并列。\n<!-- RANKING:END -->`, false);
  for (const parsed of [parsedZh, parsedEn, parsedFlat]) {
    assert.deepEqual(parsed.sources, [opencodeSource, agySource]);
    assert.deepEqual(parsed.modelIds, ['agy/gemini-4-neon', 'bench/a', 'opencode-go/glm-5.4']);
  }
  assert.equal(rankingBody({ ...draft, sources: parsedZh.sources }, true), bodyZh, '含 agy 批次中文重放必须幂等');
  assert.equal(rankingBody({ ...draft, sources: parsedEn.sources }, false), bodyEn, '含 agy 批次英文重放必须幂等');
  assertSamePublication([
    { file: 'README.md', ranking: parsedZh },
    { file: 'README.en.md', ranking: parsedEn },
    { file: 'rankings/v1.1.md', ranking: parsedFlat },
  ]);

  // 兼容守卫：从已有 opencode 扩榜升级到 opencode + agy 必须通过；篡改已发布 agy 版本必须拒绝
  const base = { digest: DIGEST, modelIds: ['bench/a'] };
  const openOnlyBody = rankingBody({
    digest: DIGEST,
    sources: [opencodeSource],
    scores: [score('bench/a', 86), score('opencode-go/glm-5.4', 77.5)],
    count: 33,
    date: '2026-12-07',
  }, true);
  assert.doesNotThrow(() => assertExtensionCompatible(parseRankingBlock(quoted(openOnlyBody), true), base, [opencodeSource, agySource]));
  assert.doesNotThrow(() => assertExtensionCompatible(parsedZh, base, [opencodeSource, agySource]));
  assert.throws(() => assertExtensionCompatible(parsedZh, base, [opencodeSource, { ...agySource, harnessVersion: '1.5.29' }]), /执行器变化/);

  // parseSource 拒绝非法 harness 标记
  for (const bad of [
    `<!-- EXTENSION-SOURCE:{"runId":"r1","digest":"${PART_DIGEST}","opencodeVersion":"opencode v2.5.1","modelIds":["agy/a"],"harness":"agy"} -->`,
    `<!-- EXTENSION-SOURCE:{"runId":"r1","digest":"${PART_DIGEST}","opencodeVersion":"opencode v2.5.1","modelIds":["agy/a"],"harness":"other","harnessVersion":"1.0"} -->`,
    `<!-- EXTENSION-SOURCE:{"runId":"r1","digest":"${PART_DIGEST}","opencodeVersion":"opencode v2.5.1","modelIds":["agy/a"],"harnessVersion":"1.5.28"} -->`,
  ]) {
    assert.throws(() => parseRankingBlock(quoted(`<!-- PROTOCOL:v1.1 ${DIGEST} -->\n<!-- EXTENSION:v1.1 base=${DIGEST} -->\n${bad}`), true),
      /来源标记无效/);
  }

  // 若 agy 批次模型全被违约剔除，榜上无 agy 行则不渲染 ‡ 与脚注
  const disqualifiedAgy = rankingBody({
    digest: DIGEST,
    sources: [agySource],
    scores: [score('bench/a', 86)],
    count: 33,
    date: '2026-12-11',
  }, true);
  assert.doesNotMatch(disqualifiedAgy, /‡|Antigravity/);
  assert.deepEqual(parseRankingBlock(quoted(disqualifiedAgy), true).sources, [agySource]);
}

/** 旧快照只在榜上改显示名；回读时还原为记录 ID，保证与正式基线的模型集核对一致。 */
function testDisplayAlias(): void {
  const body = rankingBody({ digest: DIGEST, sources: [],
    scores: [score('volc-a/deepseek-v4.1-flash', 83.7), score('bench/a', 80)], count: 33, date: '2026-12-16' }, true);
  assert.match(body, /\| 1 \| `volc\/deepseek-v4\.1-flash-1017` \| \*\*83\.7\*\* \|/);
  assert.doesNotMatch(body, /`volc-a\//);
  assert.deepEqual(parseRankingBlock(quoted(body), true).modelIds, ['volc-a/deepseek-v4.1-flash', 'bench/a']);
}

export function runSyncRankingsTests(): void {
  testDisplayAlias();
  testParse();
  testRoundTrip();
  testGuards();
  testGrouping();
  testArguments();
  testMissing();
  testAtomicWrite();
  testLegacyEntry();
  testAgyProvenance();
  console.log('✓ sync-rankings 增量发布：来源解析 / 兼容守卫 / 分组 / 缺槽报告 / 整批写入 / 旧入口 / agy 标注');
}
