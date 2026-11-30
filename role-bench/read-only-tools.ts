import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import type { RecordedToolCall } from '../runners/lib/trace.ts';

/** The only tools a read-only (answer / scripted) child may call. */
export const READ_ONLY_TOOLS: readonly string[] = ['read', 'grep', 'glob', 'list'];

/** Inputs naming a filesystem location; each is resolved against the workspace and must stay inside it. */
const PATH_KEYS = ['path', 'filePath', 'directory', 'workdir', 'cwd'] as const;
/** Inputs holding a glob pattern; absolute or parent-relative patterns could match outside the search root. */
const PATTERN_KEYS: Readonly<Record<string, readonly string[]>> = {
  glob: ['pattern', 'include'],
  grep: ['include'],
  list: ['ignore'],
};

/** Realpath of the deepest existing ancestor plus the not-yet-existing tail, so symlinks cannot hide an escape. */
function canonicalPath(path: string): string {
  let existing = path;
  const tail: string[] = [];
  while (!existsSync(existing)) {
    const parent = dirname(existing);
    if (parent === existing) return path;
    tail.unshift(basename(existing));
    existing = parent;
  }
  return join(realpathSync(existing), ...tail);
}

function isInside(root: string, target: string): boolean {
  const offset = relative(root, target);
  return offset !== '..' && !offset.startsWith(`..${sep}`) && !isAbsolute(offset);
}

function isSafePath(workspaceRoot: string, value: unknown): boolean {
  if (typeof value !== 'string' || value.trim() === '' || value.startsWith('~')) return false;
  if (value.split(sep).includes('..')) return false;
  return isInside(workspaceRoot, canonicalPath(resolve(workspaceRoot, value)));
}

function isSafePattern(value: unknown): boolean {
  const patterns = Array.isArray(value) ? value : [value];
  return patterns.every((pattern: unknown): boolean => {
    if (typeof pattern !== 'string') return false;
    const normalized = pattern.replaceAll('\\', '/').replace(/^!/, '');
    if (normalized.startsWith('/') || normalized.startsWith('~') || /^[A-Za-z]:/.test(normalized)) return false;
    // Brace alternatives can smuggle a `..` segment, so every segment of every expansion is rejected.
    return !normalized.split(/[/{},]/).includes('..');
  });
}

/** True when the call uses an allowed tool and every location it names stays inside the workspace. */
export function isReadOnlyCallAllowed(call: RecordedToolCall, workspace: string): boolean {
  if (!READ_ONLY_TOOLS.includes(call.name)) return false;
  const workspaceRoot = canonicalPath(workspace);
  for (const key of PATH_KEYS) {
    if (call.input[key] !== undefined && !isSafePath(workspaceRoot, call.input[key])) return false;
  }
  for (const key of PATTERN_KEYS[call.name] ?? []) {
    if (call.input[key] !== undefined && !isSafePattern(call.input[key])) return false;
  }
  return true;
}
