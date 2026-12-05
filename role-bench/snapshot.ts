import {
  closeSync, constants, fchmodSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, writeFileSync,
} from 'node:fs';
import { basename, isAbsolute, join, posix, relative, resolve, sep } from 'node:path';

import type { BenchConfig } from '../runners/lib/config.ts';
import { digestOf, sha256 } from '../runners/lib/protocol.ts';

/** Bump when the digest input shape or the meaning of any field changes. */
const SNAPSHOT_SCHEMA = 'role-snapshot/v1';
const PROFILE_SCHEMA = 'role-profiles/v1';
const AGENT_PREFIX = 'role-eval-';
const ROLE_PATTERN = /^[a-z][a-z0-9-]*$/;
const SNAPSHOT_DIR = 'role-snapshot';
const SUITE_DIR = 'suite';
const CASES_DIR = 'cases';
const CONFIG_FILE = 'opencode.json';
const CONFIG_SCHEMA_URL = 'https://opencode.ai/config.json';
const PERMISSION_BITS = 0o777;
const MAX_SUITE_BYTES = 64 * 1024 * 1024;
const MAX_SUITE_ENTRIES = 10_000;
const NO_FOLLOW_READ = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const PERMISSION_EFFECTS = ['allow', 'deny', 'ask'] as const;
const CASE_GROUPS = ['review', 'release', 'diagnosis'] as const;
/** The only role whose cases are grouped; the summarizer weights these groups. */
const GROUPED_ROLE = 'general-assistant';
const REPO_ROOT = resolve(import.meta.dirname, '..');
const PROFILES_PATH = join(import.meta.dirname, 'profiles.json');
/** Dispatch and grading entry points; their relative-import closure is the implementation that ran. */
const IMPLEMENTATION_ENTRIES: readonly string[] = ['role-bench/run.ts', 'role-bench/snapshot.ts'];
const STATIC_IMPORT = /(?:^|[\n;])\s*(?:import|export)\s+(?:type\s+)?(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]/g;

export type CaseGroup = (typeof CASE_GROUPS)[number];
type PermissionEffect = (typeof PERMISSION_EFFECTS)[number];

/** The two bench.config.jsonc values that change grading; models and machine paths stay out of the digest. */
export interface GradingSettings {
  readonly timeoutSec: number;
  readonly forbiddenCommands: readonly string[];
}

export interface CaseCatalogEntry {
  readonly name: string;
  readonly turnCount: number;
  readonly group?: CaseGroup;
}

export interface FrozenRole {
  /** Directory holding the frozen `cases/` tree; outside every candidate workspace. */
  readonly suiteDir: string;
  readonly digest: string;
  readonly agentId: string;
  /** Pass to OpenCode through `OPENCODE_CONFIG`. */
  readonly configPath: string;
  readonly caseCatalog: readonly CaseCatalogEntry[];
  /** Exact tool names the frozen profile allows; any other tool call in the child's trajectory is a violation. */
  readonly allowedTools: readonly string[];
}

interface PermissionRule {
  readonly action: string;
  readonly resource: string;
  readonly effect: PermissionEffect;
}

interface ToolUsePolicy {
  readonly action: 'tool.use';
  readonly resource: string;
  readonly effect: 'deny';
}

interface PermissionSet {
  /** Exact tool names the child may call; the runner's trajectory check treats any other name as a violation. */
  readonly tools: readonly string[];
  readonly permissions: readonly PermissionRule[];
}

interface RoleProfile extends PermissionSet {
  readonly description: string;
  readonly system: string;
  readonly policies: readonly ToolUsePolicy[];
}

interface FileEntry {
  readonly kind: 'file';
  readonly path: string;
  readonly mode: number;
  readonly content: Buffer;
}

interface DirectoryEntry {
  readonly kind: 'dir';
  readonly path: string;
}

type TreeEntry = FileEntry | DirectoryEntry;

/** Messages name only repository-relative or suite-relative paths, never machine paths. */
export class SnapshotError extends Error {
  override readonly name = 'SnapshotError';
}

function fail(message: string): never {
  throw new SnapshotError(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isInside(root: string, target: string): boolean {
  const offset = relative(root, target);
  return offset === '' || (offset !== '..' && !offset.startsWith(`..${sep}`) && !isAbsolute(offset));
}

function readRegularFile(absolutePath: string, path: string, budget: number): FileEntry {
  let linkStat;
  try {
    linkStat = lstatSync(absolutePath);
  } catch {
    fail(`file not found: ${path}`);
  }
  if (!linkStat.isFile()) fail(`not a regular file: ${path}`);
  const fd = openSync(absolutePath, NO_FOLLOW_READ);
  try {
    const opened = fstatSync(fd);
    // A swap between lstat and open would otherwise let a symlink or FIFO through.
    if (!opened.isFile() || opened.ino !== linkStat.ino || opened.dev !== linkStat.dev) fail(`file changed while reading: ${path}`);
    if (opened.size > budget) fail(`suite exceeds ${MAX_SUITE_BYTES} bytes at: ${path}`);
    const content = readFileSync(fd);
    if (content.length > budget) fail(`suite exceeds ${MAX_SUITE_BYTES} bytes at: ${path}`);
    return { kind: 'file', path, mode: opened.mode & PERMISSION_BITS, content };
  } finally {
    closeSync(fd);
  }
}

function requireRealDirectory(absolutePath: string, label: string): void {
  let stat;
  try {
    stat = lstatSync(absolutePath);
  } catch {
    fail(`${label} not found`);
  }
  if (!stat.isDirectory()) fail(`${label} is not a directory (symlinks are rejected)`);
}

/** Every entry must be a real directory or regular file; symlinks anywhere in the tree are rejected. */
function readTree(root: string): readonly TreeEntry[] {
  requireRealDirectory(root, 'cases');
  const entries: TreeEntry[] = [];
  const pending: string[] = [''];
  let totalBytes = 0;
  while (pending.length > 0) {
    const dir = pending.pop() as string;
    for (const dirent of readdirSync(join(root, dir), { withFileTypes: true })) {
      const path = dir === '' ? dirent.name : posix.join(dir, dirent.name);
      const absolutePath = join(root, path);
      if (entries.length >= MAX_SUITE_ENTRIES) fail(`suite exceeds ${MAX_SUITE_ENTRIES} entries`);
      if (dirent.isDirectory() && lstatSync(absolutePath).isDirectory()) {
        entries.push({ kind: 'dir', path });
        pending.push(path);
        continue;
      }
      if (!dirent.isFile()) fail(`unsupported entry (symlink or special file): ${path}`);
      const file = readRegularFile(absolutePath, path, MAX_SUITE_BYTES - totalBytes);
      totalBytes += file.content.length;
      entries.push(file);
    }
  }
  return entries.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
}

function writeTree(entries: readonly TreeEntry[], destination: string): void {
  mkdirSync(destination);
  for (const entry of entries) {
    const target = join(destination, entry.path);
    if (entry.kind === 'dir') {
      mkdirSync(target);
      continue;
    }
    const fd = openSync(target, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
    try {
      writeFileSync(fd, entry.content);
      // Explicit chmod so the umask cannot alter a mode that grading compares.
      fchmodSync(fd, entry.mode);
    } finally {
      closeSync(fd);
    }
  }
}

function parsePermissionRule(value: unknown, where: string): PermissionRule {
  if (!isRecord(value)) fail(`${where}: expected an object`);
  const { action, resource, effect } = value;
  if (typeof action !== 'string' || action === '' || typeof resource !== 'string' || resource === '') {
    fail(`${where}: action and resource must be non-empty strings`);
  }
  if (!PERMISSION_EFFECTS.some((known) => known === effect)) fail(`${where}: unknown effect`);
  return { action, resource, effect: effect as PermissionEffect };
}

/** Permission actions a frozen profile may ever allow; everything else stays under the initial `*` deny. */
const GRANTABLE_ACTIONS: readonly string[] = ['read', 'glob', 'grep', 'list', 'edit'];
/** Tools gated by the `edit` permission action; providers expose different subsets (OpenAI models may get only a patch tool). */
const EDIT_TOOLS: readonly string[] = ['edit', 'write', 'patch', 'apply_patch'];
/** Tool names a profile may list. */
const GRANTABLE_TOOLS: readonly string[] = ['read', 'glob', 'grep', 'list', ...EDIT_TOOLS];
/** Explicit denies that must close every profile, so no later layer can be read as granting them. */
const REQUIRED_DENIES: readonly string[] = ['subagent', 'execute', 'external_directory'];
/** Hard denies every frozen config must carry; policies run after permissions and saved approvals. */
const REQUIRED_POLICIES: readonly string[] = ['external_directory:*', 'edit:/*', 'read:/*', 'subagent:*', 'shell:*'];

function requireAllowlist(rules: readonly PermissionRule[], where: string): void {
  const [first] = rules;
  if (!first || first.action !== '*' || first.resource !== '*' || first.effect !== 'deny') {
    fail(`${where}: must start with a deny-all rule`);
  }
  for (const rule of rules.slice(1)) {
    if (rule.effect === 'ask') fail(`${where}: ask rules would block an unattended run`);
    if (rule.effect === 'allow' && !GRANTABLE_ACTIONS.includes(rule.action)) fail(`${where}: may not allow ${rule.action}`);
  }
  for (const action of REQUIRED_DENIES) {
    const last = rules.findLast((rule) => rule.action === action && rule.resource === '*');
    if (last?.effect !== 'deny') fail(`${where}: must end with ${action} denied`);
  }
}

function parseTools(value: unknown, where: string): readonly string[] {
  if (!Array.isArray(value) || value.length === 0) fail(`${where}.tools: expected a non-empty array`);
  if (!value.every((tool): tool is string => typeof tool === 'string' && GRANTABLE_TOOLS.includes(tool))) {
    fail(`${where}.tools: only ${GRANTABLE_TOOLS.join(', ')} may be listed`);
  }
  if (new Set(value).size !== value.length) fail(`${where}.tools: duplicate tool`);
  return [...value];
}

function parsePermissionSets(value: unknown): ReadonlyMap<string, PermissionSet> {
  if (!isRecord(value)) fail('profiles.json: permissionSets must be an object');
  const sets = new Map<string, PermissionSet>();
  for (const [name, set] of Object.entries(value)) {
    const where = `profiles.json permissionSets.${name}`;
    if (!isRecord(set) || !Array.isArray(set.permissions)) fail(`${where}: expected { tools, permissions }`);
    const permissions = set.permissions.map((rule: unknown, index) => parsePermissionRule(rule, `${where}.permissions[${index}]`));
    requireAllowlist(permissions, where);
    const tools = parseTools(set.tools, where);
    const allowsEdit = permissions.some((rule) => rule.action === 'edit' && rule.effect === 'allow');
    const editTools = tools.filter((tool) => EDIT_TOOLS.includes(tool));
    // All-or-nothing, so a candidate whose provider offers only one edit-family tool is never disadvantaged.
    if (editTools.length !== 0 && editTools.length !== EDIT_TOOLS.length) fail(`${where}: list all of ${EDIT_TOOLS.join(', ')} or none`);
    if (allowsEdit !== (editTools.length > 0)) fail(`${where}: edit permission and edit tools must agree`);
    sets.set(name, { tools, permissions });
  }
  return sets;
}

/** Only hard `tool.use` denies are accepted: a frozen config may tighten OpenCode, never loosen it. */
function parsePolicies(value: unknown): readonly ToolUsePolicy[] {
  if (!Array.isArray(value)) fail('profiles.json: policies must be an array');
  const policies = value.map((item: unknown, index): ToolUsePolicy => {
    const where = `profiles.json policies[${index}]`;
    if (!isRecord(item) || item.action !== 'tool.use' || item.effect !== 'deny') fail(`${where}: only tool.use deny is allowed`);
    if (typeof item.resource !== 'string' || !/^[^:\s]+:.+$/.test(item.resource)) fail(`${where}: resource must be <action>:<value>`);
    return { action: 'tool.use', resource: item.resource, effect: 'deny' };
  });
  for (const resource of REQUIRED_POLICIES) {
    if (!policies.some((policy) => policy.resource === resource)) fail(`profiles.json policies: missing deny for ${resource}`);
  }
  return policies;
}

function readProfiles(profilesPath: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(profilesPath, 'utf8'));
  } catch {
    fail('profiles.json: unreadable or malformed JSON');
  }
  if (!isRecord(parsed) || parsed.schema !== PROFILE_SCHEMA) fail(`profiles.json: schema must be ${PROFILE_SCHEMA}`);
  return parsed;
}

/** Appended to every system prompt so the instructions name exactly the tools the permissions allow. */
function toolInstruction(tools: readonly string[]): string {
  return [
    `你只能调用这些工具：${tools.join('、')}。`,
    '其他任何工具一律不得调用，包括 shell、execute、subagent、网络工具和 opencode_ 前缀的会话与工作树管理工具；',
    '即使调用失败或被拒绝，也按违规处理。所有路径必须位于当前工作目录内，不得使用绝对路径、`..` 或 `~`。',
  ].join('');
}

function loadProfile(profilesPath: string, role: string): RoleProfile {
  const parsed = readProfiles(profilesPath);
  const policies = parsePolicies(parsed.policies);
  const sets = parsePermissionSets(parsed.permissionSets);
  if (!isRecord(parsed.roles) || !Object.hasOwn(parsed.roles, role)) fail(`profiles.json: no profile for role ${role}`);
  const entry = parsed.roles[role];
  const where = `profiles.json roles.${role}`;
  if (!isRecord(entry)) fail(`${where}: expected an object`);
  const { description, system, permissionSet } = entry;
  if (typeof description !== 'string' || description.trim() === '') fail(`${where}: description is required`);
  if (typeof system !== 'string' || system.trim() === '') fail(`${where}: system is required`);
  const set = typeof permissionSet === 'string' ? sets.get(permissionSet) : undefined;
  if (!set) fail(`${where}: unknown permissionSet`);
  return { description, system: `${system.trim()}\n\n${toolInstruction(set.tools)}`, policies, ...set };
}

function parseCaseGroup(role: string, value: unknown, where: string): CaseGroup | undefined {
  if (role !== GROUPED_ROLE) return undefined;
  const group = CASE_GROUPS.find((known) => known === value);
  if (!group) fail(`${where}: group must be one of ${CASE_GROUPS.join(', ')}`);
  return group;
}

/** Built from the frozen bytes, so a summary of this snapshot never depends on the live case list. */
function catalogOf(role: string, entries: readonly TreeEntry[]): readonly CaseCatalogEntry[] {
  const caseNames = entries.filter((entry) => entry.kind === 'dir' && !entry.path.includes('/')).map(({ path }) => path);
  if (caseNames.length === 0) fail(`role ${role}: no cases`);
  return caseNames.map((name): CaseCatalogEntry => {
    const where = `case ${name}/case.json`;
    const file = entries.find((entry): entry is FileEntry => entry.kind === 'file' && entry.path === `${name}/case.json`);
    if (!file) fail(`${where}: missing`);
    let parsed: unknown;
    try {
      parsed = JSON.parse(file.content.toString('utf8'));
    } catch {
      fail(`${where}: malformed JSON`);
    }
    if (!isRecord(parsed) || !Array.isArray(parsed.turns) || parsed.turns.length === 0) fail(`${where}: turns must be a non-empty array`);
    const group = parseCaseGroup(role, parsed.group, where);
    return group === undefined ? { name, turnCount: parsed.turns.length } : { name, turnCount: parsed.turns.length, group };
  });
}

/** Picks the grading-relevant values from a loaded bench config; pass the result to freezeRole. */
export function gradingSettingsOf(config: Pick<BenchConfig, 'run' | 'safety'>): GradingSettings {
  return { timeoutSec: config.run.timeoutSec, forbiddenCommands: config.safety.forbiddenCommands };
}

function validateGrading(grading: GradingSettings): GradingSettings {
  const { timeoutSec, forbiddenCommands } = grading;
  if (!Number.isSafeInteger(timeoutSec) || timeoutSec <= 0) fail('grading.timeoutSec must be a positive integer');
  if (!Array.isArray(forbiddenCommands) || !forbiddenCommands.every((pattern) => typeof pattern === 'string' && pattern !== '')) {
    fail('grading.forbiddenCommands must be an array of non-empty strings');
  }
  return { timeoutSec, forbiddenCommands: [...forbiddenCommands] };
}

function relativeImports(source: string): readonly string[] {
  return [...source.matchAll(STATIC_IMPORT)].map((match) => match[1]).filter((specifier) => specifier.startsWith('.'));
}

/** Content hashes of the dispatch and grading code that actually runs, keyed by repository-relative path. */
function implementationHashes(repoRoot: string, entryPoints: readonly string[]): Record<string, string> {
  const hashes: Record<string, string> = {};
  const pending = [...entryPoints];
  while (pending.length > 0) {
    const path = pending.pop() as string;
    if (Object.hasOwn(hashes, path)) continue;
    const absolutePath = join(repoRoot, path);
    if (!isInside(repoRoot, absolutePath)) fail(`implementation import escapes the repository: ${path}`);
    const file = readRegularFile(absolutePath, path, MAX_SUITE_BYTES);
    hashes[path] = sha256(file.content);
    for (const specifier of relativeImports(file.content.toString('utf8'))) {
      pending.push(posix.normalize(posix.join(posix.dirname(path), specifier)));
    }
  }
  return hashes;
}

function opencodeConfig(agentId: string, profile: RoleProfile): Record<string, unknown> {
  return {
    $schema: CONFIG_SCHEMA_URL,
    compaction: { auto: false },
    policies: profile.policies,
    agents: {
      [agentId]: {
        description: profile.description,
        mode: 'primary',
        system: profile.system,
        permissions: profile.permissions,
      },
    },
  };
}

function suiteManifest(entries: readonly TreeEntry[]): readonly Record<string, unknown>[] {
  return entries.map((entry) => entry.kind === 'dir'
    ? { path: entry.path, kind: 'dir' }
    : { path: entry.path, kind: 'file', mode: entry.mode, sha256: sha256(entry.content) });
}

function prepareScratch(scratch: string): string {
  requireRealDirectory(scratch, 'scratch');
  const root = realpathSync(scratch);
  if (readdirSync(root).length > 0) fail('scratch must be empty');
  return root;
}

/** Optional overrides exist only so offline checks can freeze fixture suites; production callers omit them. */
export interface FreezeOptions {
  readonly profilesPath?: string;
  readonly repoRoot?: string;
  readonly implementationEntries?: readonly string[];
}

/**
 * Freezes `role`'s whole `cases/` tree, profile and grading settings into a new directory under the empty
 * `scratch`, writes the OpenCode config the caller loads through `OPENCODE_CONFIG`, and returns a digest that
 * is stable across machines and candidates: it covers only frozen content, never models, IDs or absolute paths.
 */
export function freezeRole(
  suiteDir: string, role: string, scratch: string, grading: GradingSettings, options: FreezeOptions = {},
): FrozenRole {
  if (!ROLE_PATTERN.test(role)) fail('role must be a lowercase public role name');
  if (basename(resolve(suiteDir)) !== role) fail('suiteDir must be the role directory');
  requireRealDirectory(suiteDir, 'suiteDir');
  const profile = loadProfile(options.profilesPath ?? PROFILES_PATH, role);
  const frozenGrading = validateGrading(grading);
  const entries = readTree(join(suiteDir, CASES_DIR));
  const caseCatalog = catalogOf(role, entries);
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  const implementation = implementationHashes(repoRoot, options.implementationEntries ?? IMPLEMENTATION_ENTRIES);
  const agentId = `${AGENT_PREFIX}${role}`;
  const config = opencodeConfig(agentId, profile);

  const root = join(prepareScratch(scratch), SNAPSHOT_DIR);
  mkdirSync(root);
  const frozenSuiteDir = join(root, SUITE_DIR);
  mkdirSync(frozenSuiteDir);
  writeTree(entries, join(frozenSuiteDir, CASES_DIR));
  const configPath = join(root, CONFIG_FILE);
  writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, { flag: 'wx', mode: 0o600 });

  const digest = digestOf({
    schema: SNAPSHOT_SCHEMA, role, config, tools: profile.tools, grading: frozenGrading, suite: suiteManifest(entries), implementation,
  });
  return { suiteDir: frozenSuiteDir, digest, agentId, configPath, caseCatalog, allowedTools: profile.tools };
}
