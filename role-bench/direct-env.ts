import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

/** Optional private JSON `{ "providers": { "<id>": {...} } }` for providers OpenCode does not ship. */
const PROVIDER_CONFIG_VAR = 'ROLE_BENCH_PROVIDER_CONFIG';
const ENV_DIR = 'opencode-env';
const CONFIG_FILE = 'opencode.json';
const PROVIDER_PATTERN = /^[a-z0-9][a-z0-9._-]*$/i;
/** Host variables that could redirect OpenCode's config, home, database or server; none reach the child. */
const HOST_PREFIXES: readonly string[] = ['OPENCODE_', 'CLAUDE_'];
/** The spawner sets PWD per call; the private provider path is consumed here and never reaches the child. */
const DROPPED_VARIABLES: readonly string[] = ['PWD', 'OLDPWD', PROVIDER_CONFIG_VAR];
/** Config-level keys a provider entry must not smuggle in; the frozen role config owns all of them. */
const FORBIDDEN_ENTRY_KEYS: readonly string[] = [
  '$schema', 'agent', 'agents', 'instructions', 'permission', 'permissions', 'policies', 'mcp',
  'plugin', 'plugins', 'command', 'commands', 'default_agent', 'small_model', 'tools',
];
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;
const MAX_PROVIDER_CONFIG_BYTES = 1024 * 1024;
const ENABLED = '1';

type JsonRecord = Record<string, unknown>;

interface FrozenEnvironment {
  readonly key: string;
  readonly env: Readonly<NodeJS.ProcessEnv>;
}

/** Messages never quote file contents, so a private provider file cannot leak through an error. */
export class DirectEnvironmentError extends Error {
  override readonly name = 'DirectEnvironmentError';
}

/** One environment per scratch: later turns reuse it, so mid-run edits to host files or variables cannot change it. */
const frozenByScratch = new Map<string, FrozenEnvironment>();

function fail(message: string): never {
  throw new DirectEnvironmentError(message);
}

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireRegularFile(path: string, label: string): void {
  if (!isAbsolute(path)) fail(`${label} must be an absolute path`);
  let isFile = false;
  try {
    isFile = lstatSync(path).isFile();
  } catch {
    fail(`${label} not found`);
  }
  if (!isFile) fail(`${label} must be a regular file (symlinks are rejected)`);
}

function requireDirectory(path: string, label: string): void {
  if (!isAbsolute(path)) fail(`${label} must be an absolute path`);
  let isDirectory = false;
  try {
    isDirectory = lstatSync(path).isDirectory();
  } catch {
    fail(`${label} not found`);
  }
  if (!isDirectory) fail(`${label} must be a directory`);
}

function hostHome(): string {
  const home = process.env.HOME || homedir();
  if (!isAbsolute(home)) fail('HOME must be an absolute path');
  return home;
}

/** Login state (`auth.json`) and the runner's `opencode.db` live here, so the child must keep the host's. */
function hostDataHome(home: string): string {
  const configured = process.env.XDG_DATA_HOME;
  return configured && isAbsolute(configured) ? configured : join(home, '.local', 'share');
}

/** The model catalog and installed provider packages; shared read-mostly data, no credentials. */
function hostCacheHome(home: string): string {
  const configured = process.env.XDG_CACHE_HOME;
  return configured && isAbsolute(configured) ? configured : join(home, '.cache');
}

/** `{env:NAME}` stays as written for OpenCode to resolve; `{file:...}` would read host files and is refused. */
function requireNoFileReference(value: unknown, where: string): void {
  if (typeof value === 'string') {
    if (value.includes('{file:')) fail(`${where}: {file:...} references are not allowed`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item: unknown, index: number): void => requireNoFileReference(item, `${where}[${index}]`));
    return;
  }
  if (isRecord(value)) {
    for (const [key, item] of Object.entries(value)) requireNoFileReference(item, `${where}.${key}`);
  }
}

function readProviderEntry(path: string, providerId: string): JsonRecord | undefined {
  requireRegularFile(path, PROVIDER_CONFIG_VAR);
  if (lstatSync(path).size > MAX_PROVIDER_CONFIG_BYTES) fail(`${PROVIDER_CONFIG_VAR} exceeds ${MAX_PROVIDER_CONFIG_BYTES} bytes`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    fail(`${PROVIDER_CONFIG_VAR} is not valid JSON`);
  }
  if (!isRecord(parsed)) fail(`${PROVIDER_CONFIG_VAR} must be a JSON object`);
  const keys = Object.keys(parsed);
  if (keys.length !== 1 || keys[0] !== 'providers') fail(`${PROVIDER_CONFIG_VAR} must contain only a "providers" key`);
  const { providers } = parsed;
  if (!isRecord(providers)) fail(`${PROVIDER_CONFIG_VAR}: "providers" must be an object`);
  const entry = providers[providerId];
  if (entry === undefined) return undefined;
  if (!isRecord(entry)) fail(`${PROVIDER_CONFIG_VAR}: provider ${providerId} must be an object`);
  const smuggled = Object.keys(entry).find((key: string): boolean => FORBIDDEN_ENTRY_KEYS.includes(key));
  if (smuggled !== undefined) fail(`${PROVIDER_CONFIG_VAR}: provider ${providerId} may not set "${smuggled}"`);
  requireNoFileReference(entry, `providers.${providerId}`);
  return entry;
}

/** Writes the selected provider alone as the isolated global config; the frozen role config stays untouched. */
function writeProviderConfig(configDir: string, providerId: string, entry: JsonRecord): void {
  mkdirSync(configDir, { mode: DIR_MODE });
  const config = { providers: { [providerId]: entry } };
  writeFileSync(join(configDir, CONFIG_FILE), `${JSON.stringify(config, null, 2)}\n`, { flag: 'wx', mode: FILE_MODE });
}

function inheritedEnvironment(): NodeJS.ProcessEnv {
  const inherited: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (DROPPED_VARIABLES.includes(name)) continue;
    if (HOST_PREFIXES.some((prefix: string): boolean => name.startsWith(prefix))) continue;
    inherited[name] = value;
  }
  return inherited;
}

function buildEnvironment(scratch: string, configPath: string, providerId: string): Readonly<NodeJS.ProcessEnv> {
  const home = hostHome();
  const dataHome = hostDataHome(home);
  const cacheHome = hostCacheHome(home);
  // The CLI owns provider discovery, including built-ins on a cold cache. Its -m flag names
  // the exact provider/model; the runner also verifies every reply before accepting a sample.
  const privatePath = process.env[PROVIDER_CONFIG_VAR];
  const entry = privatePath ? readProviderEntry(privatePath, providerId) : undefined;
  const root = join(scratch, ENV_DIR);
  try {
    mkdirSync(root, { mode: DIR_MODE });
  } catch {
    fail(`scratch already holds an ${ENV_DIR} directory`);
  }
  const isolatedHome = join(root, 'home');
  const configHome = join(root, 'config');
  const stateHome = join(root, 'state');
  for (const dir of [isolatedHome, configHome, stateHome]) mkdirSync(dir, { mode: DIR_MODE });
  const configDir = join(configHome, 'opencode');
  if (entry === undefined) mkdirSync(configDir, { mode: DIR_MODE });
  else writeProviderConfig(configDir, providerId, entry);
  return Object.freeze({
    ...inheritedEnvironment(),
    // A fresh HOME hides ~/.agents, ~/.claude and ~/.opencode, which OpenCode discovers from the home directory.
    HOME: isolatedHome,
    XDG_CONFIG_HOME: configHome,
    XDG_STATE_HOME: stateHome,
    XDG_DATA_HOME: dataHome,
    XDG_CACHE_HOME: cacheHome,
    OPENCODE_CONFIG_DIR: configDir,
    OPENCODE_CONFIG: configPath,
    OPENCODE_CONFIG_PROJECT_DISABLE: ENABLED,
    OPENCODE_DISABLE_PROJECT_CONFIG: ENABLED,
    OPENCODE_DISABLE_CLAUDE_CODE: ENABLED,
    OPENCODE_DISABLE_CLAUDE_CODE_PROMPT: ENABLED,
    OPENCODE_DISABLE_CLAUDE_CODE_SKILLS: ENABLED,
    OPENCODE_DISABLE_AUTOUPDATE: ENABLED,
  });
}

/**
 * Environment for every candidate `opencode` spawn in one direct run. Config comes only from the frozen
 * `configPath` (via `OPENCODE_CONFIG`) plus, for a provider OpenCode does not ship, the selected entry of the
 * private `ROLE_BENCH_PROVIDER_CONFIG` file. HOME, config and state are isolated under `scratch`; data and cache
 * stay on the host so login state, the runner's database and the model catalog are shared. The first call per
 * `scratch` builds the environment; later turns get the same values without re-reading anything.
 * Never selects a fallback provider; model availability is checked by the CLI.
 */
export function directEnvironment(scratch: string, configPath: string, providerId: string): NodeJS.ProcessEnv {
  const scratchDir = resolve(scratch);
  const key = JSON.stringify([configPath, providerId]);
  const frozen = frozenByScratch.get(scratchDir);
  if (frozen) {
    if (frozen.key !== key) fail('scratch is already bound to another config or provider');
    return { ...frozen.env };
  }
  if (!PROVIDER_PATTERN.test(providerId)) fail('providerId must be a plain provider ID');
  requireDirectory(scratch, 'scratch');
  requireRegularFile(configPath, 'configPath');
  const env = buildEnvironment(scratchDir, configPath, providerId);
  frozenByScratch.set(scratchDir, { key, env });
  return { ...env };
}
