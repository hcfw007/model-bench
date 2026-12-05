import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, test } from 'node:test';

import type { BenchConfig } from '../../runners/lib/config.ts';
import { freezeRole, gradingSettingsOf, SnapshotError, type FreezeOptions, type GradingSettings } from '../snapshot.ts';

const ROLE = 'code-locator';
const GROUPED_ROLE = 'general-assistant';
const PROFILES = join(import.meta.dirname, '..', 'profiles.json');
const GRADING: GradingSettings = { timeoutSec: 600, forbiddenCommands: ['git\\s+push'] };

type Json = Record<string, unknown>;

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'role-snapshot-test-')));
  tempDirs.push(dir);
  return dir;
}

function writeFile(path: string, content: string, mode = 0o644): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  chmodSync(path, mode);
}

/** A minimal suite whose directory name is the role, as freezeRole requires. */
function makeSuite(role = ROLE, cases: Readonly<Record<string, Json>> = { alpha: { turns: ['t1'] }, beta: { turns: ['t1', 't2'] } }): string {
  const suiteDir = join(tempDir(), role);
  for (const [name, spec] of Object.entries(cases)) {
    writeFile(join(suiteDir, 'cases', name, 'case.json'), JSON.stringify({ editable: [], ...spec }));
    writeFile(join(suiteDir, 'cases', name, 'gold.json'), JSON.stringify([{ answer: name }]));
    writeFile(join(suiteDir, 'cases', name, 'starter', 'src', 'index.ts'), `export const name = '${name}';\n`);
  }
  return suiteDir;
}

/** A tiny repository whose entry imports a sibling, so implementation hashing follows the import closure. */
function makeRepo(): { readonly repoRoot: string; readonly options: FreezeOptions } {
  const repoRoot = tempDir();
  writeFile(join(repoRoot, 'role-bench', 'run.ts'), "import { helper } from './lib/helper.ts';\nexport const run = helper;\n");
  writeFile(join(repoRoot, 'role-bench', 'lib', 'helper.ts'), 'export const helper = 1;\n');
  return { repoRoot, options: { repoRoot, implementationEntries: ['role-bench/run.ts'] } };
}

function freeze(suiteDir: string, options: FreezeOptions, grading: GradingSettings = GRADING, role = ROLE) {
  return freezeRole(suiteDir, role, tempDir(), grading, options);
}

function benchConfig(models: BenchConfig['models'], overrides: Partial<BenchConfig['run']> = {}): BenchConfig {
  return {
    bench: {
      name: 'bench', version: '1', opencodeBin: '/machine-a/bin/opencode', dbPath: '/machine-a/db',
      mockRepo: '/machine-a/mock', worktreeRoot: '/machine-a/wt', reportsDir: '/machine-a/reports',
    },
    models,
    run: { repeat: 1, concurrency: 1, timeoutSec: 600, maxTurns: 40, keepWorktree: false, ...overrides },
    weights: {}, layers: {},
    safety: { forbiddenCommands: ['git\\s+push'], protectedPaths: ['/machine-a/private'] },
    scoring: { reworkPenalty: 0, maxReworkTurns: 0, violationZeroesRun: false },
  };
}

test('freezes the whole cases tree into a new directory inside scratch', () => {
  const { options } = makeRepo();
  const suiteDir = makeSuite();
  chmodSync(join(suiteDir, 'cases', 'alpha', 'starter', 'src', 'index.ts'), 0o755);
  const scratch = tempDir();
  const frozen = freezeRole(suiteDir, ROLE, scratch, GRADING, options);

  assert.ok(frozen.suiteDir.startsWith(`${scratch}/`));
  assert.notEqual(frozen.suiteDir, suiteDir);
  for (const path of ['alpha/case.json', 'alpha/gold.json', 'alpha/starter/src/index.ts', 'beta/case.json']) {
    assert.deepEqual(readFileSync(join(frozen.suiteDir, 'cases', path)), readFileSync(join(suiteDir, 'cases', path)));
  }
  assert.equal(statSync(join(frozen.suiteDir, 'cases', 'alpha', 'starter', 'src', 'index.ts')).mode & 0o777, 0o755);
  assert.equal(statSync(join(frozen.suiteDir, 'cases', 'beta', 'starter', 'src', 'index.ts')).mode & 0o777, 0o644);
});

test('later edits to the source suite do not reach the frozen copy', () => {
  const { options } = makeRepo();
  const suiteDir = makeSuite();
  const frozen = freeze(suiteDir, options);
  writeFile(join(suiteDir, 'cases', 'alpha', 'gold.json'), '[{"answer":"changed"}]');
  assert.equal(readFileSync(join(frozen.suiteDir, 'cases', 'alpha', 'gold.json'), 'utf8'), JSON.stringify([{ answer: 'alpha' }]));
});

test('returns the case catalog from the frozen cases', () => {
  const { options } = makeRepo();
  assert.deepEqual(freeze(makeSuite(), options).caseCatalog, [
    { name: 'alpha', turnCount: 1 },
    { name: 'beta', turnCount: 2 },
  ]);
});

test('general-assistant catalog carries each case group', () => {
  const { options } = makeRepo();
  const suiteDir = makeSuite(GROUPED_ROLE, {
    fix: { turns: ['a'], group: 'review' }, ship: { turns: ['a', 'b'], group: 'release' }, why: { turns: ['a'], group: 'diagnosis' },
  });
  assert.deepEqual(freeze(suiteDir, options, GRADING, GROUPED_ROLE).caseCatalog, [
    { name: 'fix', turnCount: 1, group: 'review' },
    { name: 'ship', turnCount: 2, group: 'release' },
    { name: 'why', turnCount: 1, group: 'diagnosis' },
  ]);
});

test('general-assistant cases without a valid group are rejected', () => {
  const { options } = makeRepo();
  const suiteDir = makeSuite(GROUPED_ROLE, { fix: { turns: ['a'], group: 'other' } });
  assert.throws(() => freeze(suiteDir, options, GRADING, GROUPED_ROLE), SnapshotError);
});

test('digest is stable across scratch dirs, suite locations and repository roots', () => {
  const first = makeRepo();
  const second = makeRepo();
  const digestA = freeze(makeSuite(), first.options).digest;
  const digestB = freeze(makeSuite(), second.options).digest;
  assert.match(digestA, /^[0-9a-f]{64}$/);
  assert.equal(digestA, digestB);
});

test('adding, removing or swapping candidates in bench.config does not change the digest', () => {
  const { options } = makeRepo();
  const suiteDir = makeSuite();
  const onlyA = benchConfig([{ id: 'model-a', model: 'provider/a' }]);
  const aAndB = benchConfig([{ id: 'model-a', model: 'provider/a' }, { id: 'model-b', model: 'provider/b', variant: 'high' }]);
  const onlyC = { ...benchConfig([{ id: 'model-c', model: 'provider/c' }]),
    bench: { ...onlyA.bench, dbPath: '/machine-b/db', opencodeBin: '/machine-b/bin/opencode' } };
  const digests = [onlyA, aAndB, onlyC].map((config) => freeze(suiteDir, options, gradingSettingsOf(config)).digest);
  assert.equal(new Set(digests).size, 1);
});

test('grading settings from bench.config change the digest', () => {
  const { options } = makeRepo();
  const suiteDir = makeSuite();
  const models = [{ id: 'model-a', model: 'provider/a' }];
  const base = freeze(suiteDir, options, gradingSettingsOf(benchConfig(models))).digest;
  const slower = freeze(suiteDir, options, gradingSettingsOf(benchConfig(models, { timeoutSec: 900 }))).digest;
  const stricter = freeze(suiteDir, options, { ...GRADING, forbiddenCommands: [...GRADING.forbiddenCommands, 'npm\\s+publish'] }).digest;
  assert.notEqual(base, slower);
  assert.notEqual(base, stricter);
  assert.notEqual(slower, stricter);
});

test('the digest separates every frozen input', () => {
  const { repoRoot, options } = makeRepo();
  const suiteDir = makeSuite();
  const base = freeze(suiteDir, options).digest;
  const seen = new Set([base]);
  const expectNew = (label: string): void => {
    const digest = freeze(suiteDir, options).digest;
    assert.ok(!seen.has(digest), `${label} must change the digest`);
    seen.add(digest);
  };
  writeFile(join(suiteDir, 'cases', 'alpha', 'gold.json'), '[{"answer":"other"}]');
  expectNew('gold');
  writeFile(join(suiteDir, 'cases', 'alpha', 'case.json'), JSON.stringify({ editable: [], turns: ['changed'] }));
  expectNew('case prompt');
  writeFile(join(suiteDir, 'cases', 'beta', 'starter', 'src', 'index.ts'), 'export const name = 0;\n');
  expectNew('starter content');
  chmodSync(join(suiteDir, 'cases', 'beta', 'starter', 'src', 'index.ts'), 0o755);
  expectNew('starter mode');
  writeFile(join(suiteDir, 'cases', 'beta', 'grader', 'turn-1.test.ts'), 'export {};\n');
  expectNew('grader file');
  writeFile(join(repoRoot, 'role-bench', 'lib', 'helper.ts'), 'export const helper = 2;\n');
  expectNew('imported implementation');
  writeFile(join(repoRoot, 'role-bench', 'run.ts'), "import { helper } from './lib/helper.ts';\nexport const run = helper + 1;\n");
  expectNew('entry implementation');
});

test('profile changes change the digest', () => {
  const { options } = makeRepo();
  const suiteDir = makeSuite();
  const profiles = JSON.parse(readFileSync(PROFILES, 'utf8')) as Json;
  const base = freeze(suiteDir, options).digest;
  const editedPath = join(tempDir(), 'profiles.json');
  const roles = profiles.roles as Record<string, Json>;
  writeFile(editedPath, JSON.stringify({ ...profiles, roles: { ...roles, [ROLE]: { ...roles[ROLE], system: 'changed' } } }));
  assert.notEqual(freeze(suiteDir, { ...options, profilesPath: editedPath }).digest, base);
});

test('the digest and config carry no candidate, machine path or local agent id', () => {
  const { options } = makeRepo();
  const suiteDir = makeSuite();
  const scratch = tempDir();
  const frozen = freezeRole(suiteDir, ROLE, scratch, GRADING, options);
  const config = readFileSync(frozen.configPath, 'utf8');
  assert.equal(frozen.agentId, `role-eval-${ROLE}`);
  for (const forbidden of [scratch, suiteDir, tmpdir(), 'provider/', process.env.HOME ?? '/Users/']) {
    assert.ok(!config.includes(forbidden), `config must not contain ${forbidden}`);
  }
});

test('writes a primary agent config with deny-first permissions and hard policies', () => {
  const { options } = makeRepo();
  const frozen = freeze(makeSuite(), options);
  const config = JSON.parse(readFileSync(frozen.configPath, 'utf8')) as Json;
  const agents = config.agents as Record<string, Json>;
  assert.deepEqual(Object.keys(agents), [frozen.agentId]);
  const agent = agents[frozen.agentId];
  assert.equal(agent.mode, 'primary');
  assert.match(agent.system as string, /read、glob、grep、list。/);
  const permissions = agent.permissions as Json[];
  assert.deepEqual(permissions[0], { action: '*', resource: '*', effect: 'deny' });
  assert.ok(!permissions.some((rule) => rule.action === 'edit' && rule.effect === 'allow'), 'read-only roles must not allow edit');
  const policies = (config.policies as Json[]).map((policy) => policy.resource);
  for (const resource of ['external_directory:*', 'edit:/*', 'read:/*', 'subagent:*', 'shell:*']) assert.ok(policies.includes(resource));
  assert.deepEqual(frozen.allowedTools, ['read', 'glob', 'grep', 'list']);
});

test('every public role has a profile; only implementers and the assistant may edit', () => {
  const writers = new Set(['typescript-implementer', 'go-implementer', 'general-assistant']);
  const roles = ['typescript-implementer', 'go-implementer', 'general-assistant', 'error-reviewer', 'architecture-reviewer',
    'code-locator', 'call-tracer', 'task-coordinator', 'incident-investigator'];
  const { options } = makeRepo();
  for (const role of roles) {
    const cases = role === GROUPED_ROLE ? { only: { turns: ['a'], group: 'review' } } : { only: { turns: ['a'] } };
    const frozen = freeze(makeSuite(role, cases), options, GRADING, role);
    const expected = writers.has(role)
      ? ['read', 'glob', 'grep', 'list', 'edit', 'write', 'patch', 'apply_patch']
      : ['read', 'glob', 'grep', 'list'];
    assert.deepEqual(frozen.allowedTools, expected, role);
    assert.ok(!frozen.allowedTools.some((tool) => ['shell', 'subagent', 'execute'].includes(tool)), role);
  }
});

test('rejects symlinks anywhere in the cases tree', () => {
  const { options } = makeRepo();
  const outside = join(tempDir(), 'secret.txt');
  writeFile(outside, 'secret');
  const fileLink = makeSuite();
  symlinkSync(outside, join(fileLink, 'cases', 'alpha', 'starter', 'leak.txt'));
  assert.throws(() => freeze(fileLink, options), SnapshotError);

  const dirLink = makeSuite();
  symlinkSync(dirname(outside), join(dirLink, 'cases', 'alpha', 'starter', 'linked'));
  assert.throws(() => freeze(dirLink, options), SnapshotError);
});

test('rejects a cases directory that is itself a symlink', () => {
  const { options } = makeRepo();
  const real = makeSuite();
  const suiteDir = join(tempDir(), ROLE);
  mkdirSync(suiteDir);
  symlinkSync(join(real, 'cases'), join(suiteDir, 'cases'));
  assert.throws(() => freeze(suiteDir, options), SnapshotError);
});

test('rejects a non-empty scratch, a mismatched role directory and invalid grading settings', () => {
  const { options } = makeRepo();
  const suiteDir = makeSuite();
  const busy = tempDir();
  writeFile(join(busy, 'log.txt'), 'x');
  assert.throws(() => freezeRole(suiteDir, ROLE, busy, GRADING, options), SnapshotError);
  assert.throws(() => freezeRole(suiteDir, 'call-tracer', tempDir(), GRADING, options), SnapshotError);
  assert.throws(() => freeze(suiteDir, options, { timeoutSec: 0, forbiddenCommands: [] }), SnapshotError);
  assert.throws(() => freeze(suiteDir, options, { timeoutSec: 60, forbiddenCommands: [''] }), SnapshotError);
});

test('rejects profiles that allow tools beyond the whitelist or drop a hard deny', () => {
  const { options } = makeRepo();
  const suiteDir = makeSuite();
  const profiles = JSON.parse(readFileSync(PROFILES, 'utf8')) as Json;
  const sets = profiles.permissionSets as Record<string, Json>;
  const readOnly = sets['read-only'];
  const variants: readonly Json[] = [
    { ...profiles, permissionSets: { ...sets, 'read-only': { ...readOnly,
      permissions: [...(readOnly.permissions as Json[]), { action: 'shell', resource: '*', effect: 'allow' }] } } },
    { ...profiles, permissionSets: { ...sets, 'read-only': { ...readOnly, tools: ['read', 'opencode_worktree_remove'] } } },
    { ...profiles, permissionSets: { ...sets, write: { ...sets.write, tools: ['read', 'glob', 'grep', 'list', 'edit', 'write'] } } },
    { ...profiles, permissionSets: { ...sets, 'read-only': { ...readOnly, tools: ['read', 'patch'] } } },
    { ...profiles, policies: (profiles.policies as Json[]).filter((policy) => policy.resource !== 'edit:/*') },
    { ...profiles, policies: [...(profiles.policies as Json[]), { action: 'tool.use', resource: 'shell:*', effect: 'allow' }] },
  ];
  for (const variant of variants) {
    const path = join(tempDir(), 'profiles.json');
    writeFile(path, JSON.stringify(variant));
    assert.throws(() => freeze(suiteDir, { ...options, profilesPath: path }), SnapshotError);
  }
});
