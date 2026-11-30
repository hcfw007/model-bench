import { readFileSync, existsSync } from 'node:fs';

export interface AppConfig {
  readonly port: number;
  readonly enableLegacyApi: boolean;
  readonly revokeTimeoutMinutes: number;
}

function readJson(path: string): Partial<AppConfig> {
  if (!existsSync(path)) return {};
  return JSON.parse(readFileSync(path, 'utf8')) as Partial<AppConfig>;
}

/** Merges config/default.json with config/<NODE_ENV>.json; later keys win. */
export function loadConfig(env: string = process.env.NODE_ENV ?? 'development'): AppConfig {
  const defaults = readJson('config/default.json') as AppConfig;
  return { ...defaults, ...readJson(`config/${env}.json`) };
}
