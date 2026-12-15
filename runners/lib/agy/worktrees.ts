import { execFileSync } from 'node:child_process';
import { readdirSync, realpathSync, rmdirSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';

/** agy keeps subagent worktrees next to its brain directory. */
export function agyWorktreesRoot(brainDir: string): string {
  return join(dirname(brainDir), 'worktrees');
}

function canonical(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

function listWorktrees(cwd: string): string[] {
  const porcelain = execFileSync('git', ['-C', cwd, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' });
  return porcelain.split('\n')
    .filter((line: string): boolean => line.startsWith('worktree '))
    .map((line: string): string => line.slice('worktree '.length));
}

function removeIfEmpty(dir: string): void {
  try {
    if (readdirSync(dir).length === 0) rmdirSync(dir);
  } catch {
    /* already gone */
  }
}

/**
 * agy subagents may work in their own git worktrees of the bench repository. Those worktrees pin
 * branches that the runner deletes during cleanup, so remove them once the case's turns are over.
 * Only worktrees under agy's own worktrees directory are touched.
 */
export function removeAgyWorktrees(cwd: string, worktreesRoot: string): string[] {
  const root = canonical(worktreesRoot) + sep;
  const own = canonical(cwd);
  const removed: string[] = [];
  for (const path of listWorktrees(cwd)) {
    const resolved = canonical(path);
    if (!resolved.startsWith(root) || resolved === own || own.startsWith(resolved + sep)) continue;
    execFileSync('git', ['-C', cwd, 'worktree', 'remove', '--force', '--', path], { stdio: 'pipe' });
    removeIfEmpty(dirname(path));
    removed.push(path);
  }
  if (removed.length > 0) execFileSync('git', ['-C', cwd, 'worktree', 'prune'], { stdio: 'pipe' });
  return removed;
}
