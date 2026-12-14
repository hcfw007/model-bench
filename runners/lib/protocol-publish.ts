import { rankScores, type ModelScore } from './score.ts';

export interface RankingTableOptions {
  /** 来自 agy 执行器的模型 id；行内标 ‡ */
  readonly agyModelIds?: ReadonlySet<string>;
  /** 出现在表内的 agy CLI 版本（用于渲染表下 ‡ 脚注） */
  readonly agyVersions?: readonly string[];
}

function agyFootnote(versions: readonly string[], chinese: boolean): string {
  const versionText = versions.join(' / ');
  return chinese
    ? `‡ 用 Antigravity CLI（agy ${versionText}）执行，不是 opencode；工具调用、子代理与换模型轨迹从 agy 会话记录映射成同一格式，按相同断言判分。`
    : `‡ Run with the Antigravity CLI (agy ${versionText}) instead of opencode; tool calls, subagents and model switches are mapped from agy transcripts and graded with the same assertions.`;
}

export function rankingTable(
  scores: readonly ModelScore[], count: number, date: string, chinese: boolean, options: RankingTableOptions = {},
): string {
  const { agyModelIds, agyVersions = [] } = options;
  let hasAgyRow = false;
  const rows = rankScores([...scores]).map(({ rank, score }) => {
    const isAgy = agyModelIds?.has(score.modelId) ?? false;
    if (isAgy) hasAgyRow = true;
    return `| ${rank} | \`${score.modelId}\`${isAgy ? ' ‡' : ''} | **${score.total.toFixed(1)}** |`;
  });
  if (hasAgyRow && agyVersions.length === 0) throw new Error('渲染 agy 榜单行缺少 agy 版本');
  const footnote = hasAgyRow ? ['', agyFootnote(agyVersions, chinese)] : [];
  return [chinese ? '| # | 模型 | 总分 |' : '| # | Model | Score |', '|---|---|---|', ...rows,
    '', chinese ? `${count} 个用例 · ${date}` : `${count} cases · ${date}`, ...footnote].join('\n');
}

export function replaceRanking(source: string, body: string, quoted: boolean): string {
  const start = quoted ? '> <!-- RANKING:START -->' : '<!-- RANKING:START -->';
  const end = quoted ? '> <!-- RANKING:END -->' : '<!-- RANKING:END -->';
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = source.split(newline);
  const first = lines.indexOf(start);
  const last = lines.indexOf(end);
  const activeArchives = new Set<string>();
  for (const line of lines.slice(0, Math.max(0, first))) {
    const marker = line.match(/<!-- ARCHIVED:([^:]+):(START|END) -->/);
    if (marker?.[2] === 'START') activeArchives.add(marker[1]);
    else if (marker?.[2] === 'END') activeArchives.delete(marker[1]);
  }
  if (first < 0 || last <= first || lines.lastIndexOf(start) !== first || lines.lastIndexOf(end) !== last
    || activeArchives.size > 0 || lines.slice(first + 1, last).some((line) => line.includes('<!-- ARCHIVED:'))) {
    throw new Error('标准 RANKING 锚点缺失、重复或与归档块交叉');
  }
  const bodyLines = body.split('\n').map((line) => quoted ? (line ? `> ${line}` : '>') : line);
  return [...lines.slice(0, first + 1), ...bodyLines, ...lines.slice(last)].join(newline);
}
