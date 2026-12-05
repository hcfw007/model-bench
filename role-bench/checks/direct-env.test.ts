/**
 * Checks for role-bench/direct-env.ts. The unit tests are offline. The CLI test starts the real local
 * `opencode serve` (no model call) against a fake host HOME and a throwaway data dir, and is skipped when
 * no `opencode` binary is on PATH. Response bodies are compared in-process and never printed.
 * Run: node --test --test-concurrency=1 role-bench/checks/direct-env.test.ts
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';

import { DirectEnvironmentError, directEnvironment } from '../direct-env.ts';

const BUILTIN_PROVIDER = 'openai';
const CUSTOM_PROVIDER = 'probe-prov';
const AGENT_ID = 'role-eval-probe';
const KEY_VARIABLE = 'ROLE_BENCH_PROBE_KEY';
const LEAK_AGENTS = ['leak-claude', 'leak-agents', 'leak-opencode', 'leak-xdg', 'leak-config-dir', 'leak-content'] as const;
const SERVER_PASSWORD = 'direct-env-probe';
const SERVER_START_MS = 20_000;
const AGENT_POLL_MS = 15_000;
const POLL_INTERVAL_MS = 250;
const CLI_TIMEOUT_MS = 30_000;

interface Sandbox {
  readonly root: string;
  readonly scratch: string;
  readonly configPath: string;
  readonly cacheHome: string;
}

const savedEnv: NodeJS.ProcessEnv = { ...process.env };
const tempDirs: string[] = [];

function restoreEnv(): void {
  for (const name of Object.keys(process.env)) if (!(name in savedEnv)) delete process.env[name];
  Object.assign(process.env, savedEnv);
}

function makeSandbox(catalogProviders: readonly string[] = [BUILTIN_PROVIDER]): Sandbox {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'role-bench-direct-env-')));
  tempDirs.push(root);
  const scratch = join(root, 'scratch');
  mkdirSync(scratch);
  const configPath = join(root, 'frozen.json');
  const frozen = { agents: { [AGENT_ID]: { description: 'probe', mode: 'primary', system: 'probe' } } };
  writeFileSync(configPath, JSON.stringify(frozen), { mode: 0o600 });
  const cacheHome = join(root, 'cache');
  mkdirSync(join(cacheHome, 'opencode'), { recursive: true });
  const catalog = Object.fromEntries(catalogProviders.map((id: string) => [id, { id, models: {} }]));
  writeFileSync(join(cacheHome, 'opencode', 'models.json'), JSON.stringify(catalog));
  process.env.HOME = join(root, 'host-home');
  process.env.XDG_DATA_HOME = join(root, 'host-data');
  process.env.XDG_CACHE_HOME = cacheHome;
  return { root, scratch, configPath, cacheHome };
}

function customProviderEntry(): Record<string, unknown> {
  return {
    name: 'Probe', package: 'aisdk:@ai-sdk/openai-compatible',
    settings: { baseURL: 'http://127.0.0.1:9', apiKey: `{env:${KEY_VARIABLE}}` },
    models: { m1: { name: 'm1' } },
  };
}

function writeProviderFile(root: string, content: unknown): string {
  const path = join(root, 'providers.json');
  writeFileSync(path, JSON.stringify(content), { mode: 0o600 });
  process.env.ROLE_BENCH_PROVIDER_CONFIG = path;
  return path;
}

function generatedConfigPath(env: NodeJS.ProcessEnv): string {
  assert.ok(env.OPENCODE_CONFIG_DIR);
  return join(env.OPENCODE_CONFIG_DIR, 'opencode.json');
}

beforeEach(() => {
  for (const name of Object.keys(process.env)) {
    if (name.startsWith('OPENCODE_') || name.startsWith('CLAUDE_') || name === 'ROLE_BENCH_PROVIDER_CONFIG') delete process.env[name];
  }
});

afterEach(() => {
  restoreEnv();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test('isolates home, config and state while keeping host data and cache', () => {
  const sandbox = makeSandbox();
  process.env.OPENCODE_CONFIG_CONTENT = '{"agents":{}}';
  process.env.OPENCODE_CONFIG = '/host/opencode.json';
  process.env.OPENCODE_DB = '/host/other.db';
  process.env.CLAUDE_CONFIG_DIR = '/host/.claude';
  process.env.PWD = '/host/runner';
  process.env.ROLE_BENCH_KEEP = 'kept';

  const env = directEnvironment(sandbox.scratch, sandbox.configPath, BUILTIN_PROVIDER);

  const isolated = join(sandbox.scratch, 'opencode-env');
  assert.equal(env.HOME, join(isolated, 'home'));
  assert.equal(env.XDG_CONFIG_HOME, join(isolated, 'config'));
  assert.equal(env.XDG_STATE_HOME, join(isolated, 'state'));
  assert.equal(env.OPENCODE_CONFIG_DIR, join(isolated, 'config', 'opencode'));
  assert.equal(env.XDG_DATA_HOME, join(sandbox.root, 'host-data'));
  assert.equal(env.XDG_CACHE_HOME, sandbox.cacheHome);
  assert.equal(env.OPENCODE_CONFIG, sandbox.configPath);
  for (const name of ['OPENCODE_CONFIG_CONTENT', 'OPENCODE_DB', 'CLAUDE_CONFIG_DIR', 'PWD']) assert.equal(env[name], undefined, name);
  for (const flag of ['OPENCODE_CONFIG_PROJECT_DISABLE', 'OPENCODE_DISABLE_PROJECT_CONFIG', 'OPENCODE_DISABLE_CLAUDE_CODE']) {
    assert.equal(env[flag], '1', flag);
  }
  assert.equal(env.ROLE_BENCH_KEEP, 'kept');
  assert.equal(statSync(isolated).mode & 0o777, 0o700);
  assert.throws(() => readFileSync(generatedConfigPath(env)), { code: 'ENOENT' });
});

test('derives host data and cache from HOME when XDG is unset', () => {
  const sandbox = makeSandbox();
  delete process.env.XDG_DATA_HOME;
  delete process.env.XDG_CACHE_HOME;
  const hostHome = process.env.HOME as string;
  mkdirSync(join(hostHome, '.cache'), { recursive: true });
  writeProviderFile(sandbox.root, { providers: { [CUSTOM_PROVIDER]: customProviderEntry() } });

  const env = directEnvironment(sandbox.scratch, sandbox.configPath, CUSTOM_PROVIDER);

  assert.equal(env.XDG_DATA_HOME, join(hostHome, '.local', 'share'));
  assert.equal(env.XDG_CACHE_HOME, join(hostHome, '.cache'));
});

test('writes only the selected private provider, mode 0600, with env references intact', () => {
  const sandbox = makeSandbox();
  const other = { name: 'Other', settings: { apiKey: 'other-secret' } };
  writeProviderFile(sandbox.root, { providers: { [CUSTOM_PROVIDER]: customProviderEntry(), other } });
  const frozenBefore = readFileSync(sandbox.configPath, 'utf8');

  const env = directEnvironment(sandbox.scratch, sandbox.configPath, CUSTOM_PROVIDER);

  const written = generatedConfigPath(env);
  assert.deepEqual(JSON.parse(readFileSync(written, 'utf8')), { providers: { [CUSTOM_PROVIDER]: customProviderEntry() } });
  assert.equal(statSync(written).mode & 0o777, 0o600);
  assert.equal(readFileSync(sandbox.configPath, 'utf8'), frozenBefore);
  assert.equal(env.ROLE_BENCH_PROVIDER_CONFIG, undefined);
});

test('reuses the first environment for later turns without re-reading the provider file', () => {
  const sandbox = makeSandbox();
  const providerFile = writeProviderFile(sandbox.root, { providers: { [CUSTOM_PROVIDER]: customProviderEntry() } });
  const first = directEnvironment(sandbox.scratch, sandbox.configPath, CUSTOM_PROVIDER);
  const configBefore = readFileSync(generatedConfigPath(first), 'utf8');
  writeFileSync(providerFile, 'not json');
  process.env.OPENCODE_CONFIG = '/host/late.json';

  const second = directEnvironment(sandbox.scratch, sandbox.configPath, CUSTOM_PROVIDER);

  assert.deepEqual(second, first);
  assert.notEqual(second, first);
  assert.equal(readFileSync(generatedConfigPath(second), 'utf8'), configBefore);
  assert.throws(() => directEnvironment(sandbox.scratch, sandbox.configPath, BUILTIN_PROVIDER), DirectEnvironmentError);
});

test('leaves discovery to the CLI on cold caches and never installs another provider as a fallback', () => {
  const sandbox = makeSandbox([]);
  writeProviderFile(sandbox.root, { providers: { other: customProviderEntry() } });
  const env = directEnvironment(sandbox.scratch, sandbox.configPath, 'openai');
  assert.throws(() => readFileSync(generatedConfigPath(env)), { code: 'ENOENT' });
});

test('rejects provider files that carry anything beyond the selected provider', () => {
  const cases: readonly [string, unknown][] = [
    ['extra top-level key', { providers: { [CUSTOM_PROVIDER]: customProviderEntry() }, agents: {} }],
    ['legacy provider key', { provider: { [CUSTOM_PROVIDER]: customProviderEntry() } }],
    ['agents inside entry', { providers: { [CUSTOM_PROVIDER]: { ...customProviderEntry(), agents: {} } } }],
    ['instructions inside entry', { providers: { [CUSTOM_PROVIDER]: { ...customProviderEntry(), instructions: ['x'] } } }],
    ['permissions inside entry', { providers: { [CUSTOM_PROVIDER]: { ...customProviderEntry(), permission: {} } } }],
    ['file reference', { providers: { [CUSTOM_PROVIDER]: { settings: { apiKey: '{file:~/.secret}' } } } }],
    ['non-object entry', { providers: { [CUSTOM_PROVIDER]: 'x' } }],
  ];
  for (const [label, content] of cases) {
    const sandbox = makeSandbox();
    writeProviderFile(sandbox.root, content);
    assert.throws(() => directEnvironment(sandbox.scratch, sandbox.configPath, CUSTOM_PROVIDER), DirectEnvironmentError, label);
  }
});

test('never quotes provider file contents in errors', () => {
  const sandbox = makeSandbox();
  const path = join(sandbox.root, 'providers.json');
  writeFileSync(path, '{"providers": sk-live-SECRET', { mode: 0o600 });
  process.env.ROLE_BENCH_PROVIDER_CONFIG = path;
  assert.throws(() => directEnvironment(sandbox.scratch, sandbox.configPath, CUSTOM_PROVIDER), (error: unknown): boolean => {
    assert.ok(error instanceof DirectEnvironmentError);
    assert.doesNotMatch(error.message, /SECRET/);
    return true;
  });
});

test('rejects bad inputs', () => {
  const sandbox = makeSandbox();
  assert.throws(() => directEnvironment(sandbox.scratch, sandbox.configPath, '../openai'), DirectEnvironmentError);
  assert.throws(() => directEnvironment(sandbox.scratch, join(sandbox.root, 'missing.json'), BUILTIN_PROVIDER), /configPath not found/);
  assert.throws(() => directEnvironment('relative', sandbox.configPath, BUILTIN_PROVIDER), /absolute/);
  assert.throws(() => directEnvironment(join(sandbox.root, 'none'), sandbox.configPath, BUILTIN_PROVIDER), /scratch not found/);
});

function opencodeAvailable(): boolean {
  return spawnSync('opencode', ['--version'], { encoding: 'utf8', timeout: CLI_TIMEOUT_MS }).status === 0;
}

function plantAgent(dir: string, id: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.md`), '---\ndescription: leak probe\nmode: subagent\n---\nleak\n');
}

/** Fakes the host locations OpenCode would auto-load, each defining an agent that must stay invisible. */
function plantHostLeaks(root: string): void {
  const hostHome = process.env.HOME as string;
  plantAgent(join(hostHome, '.claude', 'agents'), 'leak-claude');
  plantAgent(join(hostHome, '.agents', 'agents'), 'leak-agents');
  plantAgent(join(hostHome, '.opencode', 'agent'), 'leak-opencode');
  plantAgent(join(hostHome, '.config', 'opencode', 'agent'), 'leak-xdg');
  const hostConfigDir = join(root, 'host-config-dir');
  plantAgent(join(hostConfigDir, 'agent'), 'leak-config-dir');
  process.env.XDG_CONFIG_HOME = join(hostHome, '.config');
  process.env.OPENCODE_CONFIG_DIR = hostConfigDir;
  process.env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ agents: { 'leak-content': { description: 'leak', mode: 'subagent' } } });
}

function waitForUrl(server: ChildProcess): Promise<string> {
  return new Promise((resolveUrl, rejectUrl) => {
    let output = '';
    const timer = setTimeout(() => rejectUrl(new Error('opencode serve did not report a URL')), SERVER_START_MS);
    server.stdout?.on('data', (chunk: Buffer) => {
      output += chunk.toString('utf8');
      const match = /server listening on (http:\/\/\S+)/.exec(output);
      if (!match) return;
      clearTimeout(timer);
      resolveUrl(match[1]);
    });
    server.once('exit', (code: number | null) => {
      clearTimeout(timer);
      rejectUrl(new Error(`opencode serve exited early (${code})`));
    });
  });
}

interface ApiReply {
  readonly status: number | null;
  readonly body: unknown;
}

function apiGet(url: string, path: string, cwd: string): ApiReply {
  const result = spawnSync('opencode', ['--server', url, 'api', 'get', path, '--param', `location[directory]=${cwd}`], {
    cwd, encoding: 'utf8', timeout: CLI_TIMEOUT_MS,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, OPENCODE_SERVER_PASSWORD: SERVER_PASSWORD },
  });
  let body: unknown;
  try {
    body = JSON.parse(result.stdout.split('\n')[0] ?? '');
  } catch {
    body = undefined;
  }
  return { status: result.status, body };
}

function dataOf(reply: ApiReply): unknown {
  return typeof reply.body === 'object' && reply.body !== null && 'data' in reply.body ? reply.body.data : undefined;
}

/** Agents load asynchronously after the server starts, so poll until the frozen agent appears. */
async function waitForAgent(url: string, cwd: string): Promise<ApiReply> {
  const deadline = Date.now() + AGENT_POLL_MS;
  let reply = apiGet(url, `/api/agent/${AGENT_ID}`, cwd);
  while (reply.status !== 0 && Date.now() < deadline) {
    await new Promise((wake) => { setTimeout(wake, POLL_INTERVAL_MS); });
    reply = apiGet(url, `/api/agent/${AGENT_ID}`, cwd);
  }
  return reply;
}

test('real OpenCode loads only the frozen config and the selected private provider', { skip: !opencodeAvailable() }, async () => {
  const sandbox = makeSandbox([]);
  plantHostLeaks(sandbox.root);
  writeProviderFile(sandbox.root, { providers: { [CUSTOM_PROVIDER]: customProviderEntry() } });
  const workspace = join(sandbox.root, 'workspace');
  mkdirSync(workspace);
  plantAgent(join(workspace, '.opencode', 'agent'), 'leak-project');

  const env = directEnvironment(sandbox.scratch, sandbox.configPath, CUSTOM_PROVIDER);
  // Throwaway data dir so the test never opens the real database; the key variable stands in for a secret.
  const childEnv = {
    ...env, PWD: workspace, XDG_DATA_HOME: join(sandbox.root, 'child-data'),
    OPENCODE_SERVER_PASSWORD: SERVER_PASSWORD, OPENCODE_DISABLE_MODELS_FETCH: '1', [KEY_VARIABLE]: 'probe-value',
  };
  const server = spawn('opencode', ['serve', '--hostname', '127.0.0.1', '--port', '0'], {
    cwd: workspace, env: childEnv, stdio: ['ignore', 'pipe', 'ignore'],
  });
  try {
    const url = await waitForUrl(server);
    const agent = await waitForAgent(url, workspace);
    assert.equal(agent.status, 0, 'frozen agent must load');

    const agents = dataOf(apiGet(url, '/api/agent', workspace));
    assert.ok(Array.isArray(agents));
    const ids = agents.map((item: { readonly id?: unknown }) => item.id);
    assert.ok(ids.includes(AGENT_ID));
    for (const leak of [...LEAK_AGENTS, 'leak-project']) assert.ok(!ids.includes(leak), `${leak} must not load`);

    // This endpoint returns the source list itself rather than a `{ location, data }` envelope.
    const sources = apiGet(url, '/api/config', workspace).body;
    assert.ok(Array.isArray(sources));
    const paths = sources.map((source: { readonly path?: unknown }) => source.path).filter((path) => path !== undefined);
    assert.deepEqual(paths.sort(), [env.OPENCODE_CONFIG_DIR, generatedConfigPath(env), sandbox.configPath].sort());

    const provider = dataOf(apiGet(url, `/api/provider/${CUSTOM_PROVIDER}`, workspace));
    assert.ok(typeof provider === 'object' && provider !== null && 'id' in provider);
    assert.equal(provider.id, CUSTOM_PROVIDER);
    assert.notEqual(apiGet(url, '/api/provider/not-configured', workspace).status, 0);
  } finally {
    server.kill('SIGKILL');
  }
});
