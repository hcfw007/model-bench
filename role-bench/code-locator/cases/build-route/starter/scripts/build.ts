import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

import { bundle } from './bundle.ts';

interface TargetSpec {
  readonly handlerSet: 'v1' | 'v2';
  readonly overrides: Readonly<Record<string, string>>;
  readonly outDir: string;
}

type AliasMap = Readonly<Record<string, string>>;

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T;
}

/** Alias resolution: the handler set's map first, then per-target overrides replace individual entries. */
export function resolveAliases(target: TargetSpec): AliasMap {
  const base = readJson<AliasMap>(`build/aliases.${target.handlerSet}.json`);
  return { ...base, ...target.overrides };
}

function main(): void {
  const { values } = parseArgs({ options: { target: { type: 'string' } } });
  const name = values.target ?? 'canary';
  const targets = readJson<Record<string, TargetSpec>>('build/targets.json');
  const target = targets[name];
  if (!target) throw new Error(`unknown build target: ${name}`);
  bundle({ entry: 'src/server.ts', outDir: target.outDir, alias: resolveAliases(target) });
}

main();
