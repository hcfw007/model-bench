import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { resolveModelRef, type AgyConfig, type BenchConfig, type ModelSpec } from '../config.ts';

const AGY_PREFIX = 'agy/';

export function isAgyRef(ref: string): boolean {
  return ref.startsWith(AGY_PREFIX);
}

export function toAgyModel(ref: string): string {
  if (!isAgyRef(ref)) {
    throw new Error(`expected agy/ model ref, got: ${ref}`);
  }
  const parts = ref.split('#');
  if (parts.length !== 2) {
    throw new Error(`agy model ref requires explicit #variant: ${ref}`);
  }
  const [base, variant] = parts;
  const model = base.slice(AGY_PREFIX.length).trim();
  const trimmedVariant = variant.trim();
  if (!model || !trimmedVariant) {
    throw new Error(`invalid agy model ref: ${ref}`);
  }
  return `${model}-${trimmedVariant}`;
}

export function switchAgyModelRef(cfg: BenchConfig, modelRef: string): string {
  const modelId = (ref: string): string => ref.split('#')[0];
  const switchModel = cfg.agy?.switchModel;
  const switchFallback = cfg.agy?.switchFallback;
  if (!switchModel) throw new Error('agy.switchModel is required for agy model switch cases');
  const candidate = modelId(switchModel) === modelId(modelRef) ? switchFallback : switchModel;
  if (!candidate || modelId(candidate) === modelId(modelRef)) {
    throw new Error('agy model switch requires a different configured fallback model');
  }
  toAgyModel(candidate);
  return candidate;
}

export function agyVersion(binary: string): string {
  const version = execFileSync(binary, ['--version'], { encoding: 'utf8', timeout: 10_000 }).trim();
  if (!version) throw new Error('未取得 agy 版本');
  return version;
}

export interface AgyHarnessRecord {
  readonly harness: 'agy';
  readonly agyVersion: string;
  readonly models: ReadonlyArray<{ readonly id: string; readonly agyModel: string }>;
  readonly switchModel?: string;
  readonly switchFallback?: string;
}

export function specToAgyModel(spec: ModelSpec): string {
  const ref = resolveModelRef(spec.model) + (spec.variant ? `#${spec.variant}` : '');
  return toAgyModel(ref);
}

export function writeAgyHarness(
  outDir: string,
  agy: AgyConfig,
  specs: readonly ModelSpec[],
  version: string,
): void {
  const payload: AgyHarnessRecord = {
    harness: 'agy',
    agyVersion: version,
    models: specs.map((spec) => ({ id: spec.id, agyModel: specToAgyModel(spec) })),
    ...(agy.switchModel !== undefined ? { switchModel: agy.switchModel } : {}),
    ...(agy.switchFallback !== undefined ? { switchFallback: agy.switchFallback } : {}),
  };
  mkdirSync(outDir, { recursive: true });
  writeFileSync(resolve(outDir, 'agy-harness.json'), `${JSON.stringify(payload, null, 2)}\n`, { flag: 'wx' });
}
