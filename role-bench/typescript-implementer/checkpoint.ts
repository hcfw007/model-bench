import { spawnSync } from 'node:child_process';
import {
  chmodSync, closeSync, constants, cpSync, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync,
  openSync, readdirSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';

export interface TurnCheck {
  readonly turn: number;
  readonly passed: boolean;
}

export interface CheckpointGrade {
  readonly scopePassed: boolean;
  readonly checks: TurnCheck[];
}

interface FileEntry {
  readonly kind: 'file';
  readonly content: Buffer;
  readonly mode: number;
}

interface DirectoryEntry {
  readonly kind: 'dir';
}

type TreeEntry = FileEntry | DirectoryEntry;
type Tree = ReadonlyMap<string, TreeEntry>;

type TapSummaryKey = (typeof TAP_SUMMARY_KEYS)[number];
type TapSummary = Readonly<Record<TapSummaryKey, number>>;

interface TurnTest {
  readonly turn: number;
  readonly fileName: string;
  readonly content: Buffer;
}

class TreeViolation extends Error {
  override readonly name = 'TreeViolation';
}

class GradingInfrastructureError extends Error {
  override readonly name = 'GradingInfrastructureError';
}

const DIRECTORY: DirectoryEntry = { kind: 'dir' };
const MAX_TREE_BYTES = 64 * 1024 * 1024;
const TURN_TIMEOUT_MS = 120_000;
const MIN_NODE_MAJOR = 24;
const PERMISSION_BITS = 0o777;
const MAX_REPORT_BYTES = 1024 * 1024;
const TAP_SUMMARY_KEYS = ['tests', 'suites', 'pass', 'fail', 'cancelled', 'skipped', 'todo', 'duration_ms'] as const;
const TAP_SUMMARY_LINE = /^# (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) (\d+(?:\.\d+)?)$/;
const NO_FOLLOW_READ = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
const GO_TEST_BASE = ['go', 'test', '-json', '-race', '-p=1', '-count=1', '-timeout=45s'] as const;
const GO_TURN_TIMEOUT_MS = 120_000;
const GO_PROBE_TIMEOUT_MS = 30_000;
const GO_MAX_PROCS = 2;
const GO_MEMORY_LIMIT = '512MiB';
const GO_MAX_REPORT_BYTES = 8 * 1024 * 1024;
/** Top-level test functions as `go test` discovers them: TestXxx where Xxx does not start lowercase. */
const GO_TEST_FUNC = /^func\s+(Test(?![a-z])\w*)\s*\(\s*\w+\s+\*testing\.T\s*\)/gm;
/** Go 1.20 added test2json framing markers, so test output cannot forge `--- PASS` lines in `-json` mode. */
const MIN_GO_VERSION = [1, 20, 0] as const;
const GO_PROBE_MODULE = 'module rolebenchprobe\n\ngo 1.20\n';
const GO_PROBE_TEST_NAME = 'TestRoleBenchProbe';
const GO_PROBE_TEST = [
  'package rolebenchprobe', '', 'import "testing"', '',
  `func ${GO_PROBE_TEST_NAME}(t *testing.T) {`, '\tdone := make(chan int)', '\tgo func() { done <- 1 }()',
  '\tif <-done != 1 {', '\t\tt.Fatal("probe")', '\t}', '}', '',
].join('\n');
const DARWIN_SANDBOX = '/usr/bin/sandbox-exec';
const DARWIN_NO_NETWORK_PROFILE = '(version 1)(allow default)(deny network-outbound (remote ip))(deny network-inbound (local ip))';
const LINUX_UNSHARE = '/usr/bin/unshare';

function readRegularFile(path: string, maxBytes: number): FileEntry {
  const linkStat = lstatSync(path);
  if (!linkStat.isFile()) throw new TreeViolation(`not a regular file: ${path}`);
  const fd = openSync(path, NO_FOLLOW_READ);
  try {
    const openedStat = fstatSync(fd);
    // A swap between lstat and open would otherwise let a symlink or FIFO slip through.
    if (!openedStat.isFile() || openedStat.ino !== linkStat.ino || openedStat.dev !== linkStat.dev) {
      throw new TreeViolation(`file changed while reading: ${path}`);
    }
    if (openedStat.size > maxBytes) throw new TreeViolation(`file exceeds remaining budget: ${path}`);
    const content = readFileSync(fd);
    // The file may grow between fstat and read, so the budget is enforced again on actual bytes.
    if (content.length > maxBytes) throw new TreeViolation(`file exceeds remaining budget: ${path}`);
    return { kind: 'file', content, mode: openedStat.mode & PERMISSION_BITS };
  } finally {
    closeSync(fd);
  }
}

function snapshotTree(root: string): Tree {
  const rootStat = lstatSync(root);
  if (!rootStat.isDirectory()) throw new TreeViolation(`not a directory: ${root}`);
  const tree = new Map<string, TreeEntry>();
  let totalBytes = 0;
  const pending: string[] = [''];
  while (pending.length > 0) {
    const relativeDir = pending.pop() as string;
    for (const dirent of readdirSync(join(root, relativeDir), { withFileTypes: true })) {
      const relativePath = relativeDir === '' ? dirent.name : posix.join(relativeDir, dirent.name);
      const absolutePath = join(root, relativePath);
      if (dirent.isDirectory() && lstatSync(absolutePath).isDirectory()) {
        tree.set(relativePath, DIRECTORY);
        pending.push(relativePath);
        continue;
      }
      if (!dirent.isFile()) throw new TreeViolation(`unsupported entry: ${relativePath}`);
      const file = readRegularFile(absolutePath, MAX_TREE_BYTES - totalBytes);
      totalBytes += file.content.length;
      tree.set(relativePath, file);
    }
  }
  return tree;
}

function materializeTree(tree: Tree, destination: string): void {
  const paths = [...tree.keys()].sort();
  for (const relativePath of paths) {
    const entry = tree.get(relativePath) as TreeEntry;
    const target = join(destination, relativePath);
    if (entry.kind === 'dir') {
      mkdirSync(target);
      continue;
    }
    writeFileSync(target, entry.content, { flag: 'wx', mode: entry.mode });
    chmodSync(target, entry.mode);
  }
}

function normalizeEditable(editable: readonly string[]): ReadonlySet<string> {
  const normalized = new Set<string>();
  for (const path of editable) {
    const candidate = posix.normalize(path.replaceAll('\\', '/'));
    const isEscaping = candidate === '..' || candidate.startsWith('../');
    if (path === '' || candidate === '.' || posix.isAbsolute(candidate) || isEscaping || candidate.endsWith('/')) {
      throw new Error(`invalid editable path: ${JSON.stringify(path)}`);
    }
    normalized.add(candidate);
  }
  return normalized;
}

function sameEntry(left: TreeEntry, right: TreeEntry): boolean {
  if (left.kind === 'dir' || right.kind === 'dir') return left.kind === right.kind;
  return left.mode === right.mode && left.content.equals(right.content);
}

function parentDirectoryExists(baseline: Tree, relativePath: string): boolean {
  const parent = posix.dirname(relativePath);
  return parent === '.' || baseline.get(parent)?.kind === 'dir';
}

function isWithinScope(baseline: Tree, candidate: Tree, editable: ReadonlySet<string>): boolean {
  for (const path of editable) {
    const baselineEntry = baseline.get(path);
    if (baselineEntry?.kind === 'dir') return false;
    if (!baselineEntry && !parentDirectoryExists(baseline, path)) return false;
    if (candidate.get(path)?.kind !== 'file') return false;
  }
  for (const [path, entry] of baseline) {
    if (editable.has(path)) continue;
    const candidateEntry = candidate.get(path);
    if (!candidateEntry || !sameEntry(entry, candidateEntry)) return false;
  }
  for (const path of candidate.keys()) {
    if (!baseline.has(path) && !editable.has(path)) return false;
  }
  return true;
}

function trySnapshot(root: string): Tree | null {
  try {
    return snapshotTree(root);
  } catch (error: unknown) {
    if (error instanceof TreeViolation) return null;
    const code = error instanceof Error && 'code' in error ? error.code : undefined;
    // ELOOP comes from O_NOFOLLOW hitting a symlink that replaced a checked file.
    if (code === 'ELOOP' || code === 'ENOENT') return null;
    throw error;
  }
}

function loadTurnTests(caseDir: string, turn: number, fileNameFor: (turn: number) => string): TurnTest[] {
  if (!Number.isInteger(turn) || turn < 1) throw new Error(`invalid turn: ${turn}`);
  const graderDir = join(caseDir, 'grader');
  const tests: TurnTest[] = [];
  for (let current = 1; current <= turn; current += 1) {
    const fileName = fileNameFor(current);
    tests.push({ turn: current, fileName, content: readRegularFile(join(graderDir, fileName), MAX_TREE_BYTES).content });
  }
  return tests;
}

function assertNodeVersion(): void {
  const major = Number(process.versions.node.split('.')[0]);
  if (major < MIN_NODE_MAJOR) throw new Error(`Node ${MIN_NODE_MAJOR}+ required, got ${process.versions.node}`);
}

function parseTapSummary(report: string): TapSummary | null {
  const lines = report.split('\n').map((line) => line.trimEnd()).filter((line) => line !== '');
  // The summary is the reporter's last output; anything after it means the run did not end normally.
  if (!lines.at(-1)?.startsWith('# duration_ms ')) return null;
  const values = new Map<string, number>();
  for (const line of lines.slice(-TAP_SUMMARY_KEYS.length)) {
    const match = TAP_SUMMARY_LINE.exec(line);
    if (!match) return null;
    values.set(match[1] as string, Number(match[2]));
  }
  if (!TAP_SUMMARY_KEYS.every((key) => values.has(key))) return null;
  return Object.fromEntries(values) as TapSummary;
}

function isCompletePass(summary: TapSummary): boolean {
  return summary.tests > 0 && summary.pass === summary.tests && summary.fail === 0
    && summary.cancelled === 0 && summary.skipped === 0 && summary.todo === 0;
}

function runTurnTest(runDir: string, test: TurnTest, checkpoint: number): boolean {
  // The hidden test replaces any same-named file so a candidate cannot supply its own grader.
  writeFileSync(join(runDir, test.fileName), test.content, { flag: 'w', mode: 0o644 });
  const result = spawnSync(process.execPath, [
    '--max-old-space-size=256', '--test', '--test-concurrency=1', '--test-isolation=none',
    '--test-reporter=tap', '--test-reporter-destination=stdout', test.fileName,
  ], {
    cwd: runDir,
    env: { PATH: process.env.PATH ?? '', HOME: runDir, TMPDIR: runDir, NODE_ENV: 'test',
      ROLE_BENCH_CHECKPOINT: String(checkpoint) },
    stdio: ['ignore', 'pipe', 'ignore'],
    encoding: 'utf8',
    maxBuffer: MAX_REPORT_BYTES,
    timeout: TURN_TIMEOUT_MS,
    killSignal: 'SIGKILL',
  });
  if (result.error) {
    const code = 'code' in result.error ? result.error.code : undefined;
    // ENOBUFS means the candidate flooded stdout and was killed; that is a candidate failure.
    if (code === 'ETIMEDOUT' || code === 'ENOBUFS') return false;
    throw new GradingInfrastructureError(`failed to run ${test.fileName}: ${result.error.message}`, { cause: result.error });
  }
  if (result.status !== 0 || result.signal !== null) return false;
  const summary = parseTapSummary(result.stdout);
  return summary !== null && isCompletePass(summary);
}

function runChecks(runTree: Tree, tests: readonly TurnTest[], checkpoint: number): TurnCheck[] {
  const checks: TurnCheck[] = [];
  for (const test of tests) {
    // Each turn gets a fresh copy so earlier tests cannot leave artifacts that help later ones.
    const runDir = mkdtempSync(join(tmpdir(), 'ts-implementer-run-'));
    try {
      materializeTree(runTree, runDir);
      checks.push({ turn: test.turn, passed: runTurnTest(runDir, test, checkpoint) });
    } finally {
      rmSync(runDir, { recursive: true, force: true });
    }
  }
  return checks;
}

interface GoModule {
  readonly dir: string;
  readonly goVersion: readonly number[];
}

interface GoTestEvent {
  readonly Action?: unknown;
  readonly Package?: unknown;
  readonly Test?: unknown;
}

function parseVersion(text: string): readonly number[] | null {
  const match = /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(text);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)] : null;
}

function versionAtLeast(actual: readonly number[], required: readonly number[]): boolean {
  for (let index = 0; index < required.length; index += 1) {
    const difference = (actual[index] ?? 0) - (required[index] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return true;
}

/** Starter defects (no module, external requires, unsupported go directive) are grader problems, not candidate failures. */
function readGoModule(tree: Tree): GoModule {
  const modules = [...tree.entries()].filter(([path, entry]) => entry.kind === 'file' && posix.basename(path) === 'go.mod');
  if (modules.length !== 1) throw new GradingInfrastructureError(`starter must contain exactly one go.mod, found ${modules.length}`);
  const [path, entry] = modules[0];
  const text = (entry as FileEntry).content.toString('utf8');
  if (/^\s*require\b/m.test(text)) throw new GradingInfrastructureError('starter go.mod must not require external modules');
  const directive = /^\s*go\s+(\S+)\s*$/m.exec(text)?.[1];
  const goVersion = directive === undefined ? null : parseVersion(directive);
  if (!goVersion) throw new GradingInfrastructureError('starter go.mod has no readable go directive');
  return { dir: posix.dirname(path), goVersion };
}

function hiddenTestNames(test: TurnTest): readonly string[] {
  const names = [...test.content.toString('utf8').matchAll(GO_TEST_FUNC)].map((match) => match[1] as string);
  if (names.length === 0) throw new GradingInfrastructureError(`${test.fileName} declares no Test function`);
  return [...new Set(names)];
}

function goEnvironment(runDir: string, goCache: string): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH ?? '',
    HOME: runDir,
    TMPDIR: runDir,
    GOCACHE: goCache,
    GOPATH: join(runDir, '.gopath'),
    GOMODCACHE: join(runDir, '.gopath', 'mod'),
    // No proxy, no checksum database and no toolchain download: a case with external modules cannot build.
    GOPROXY: 'off',
    GOSUMDB: 'off',
    GOTOOLCHAIN: 'local',
    GOFLAGS: '-mod=readonly',
    GOWORK: 'off',
    GOENV: 'off',
    GOMAXPROCS: String(GO_MAX_PROCS),
    GOMEMLIMIT: GO_MEMORY_LIMIT,
  };
}

function goQuery(args: readonly string[]): string {
  const result = spawnSync('go', args, {
    env: { PATH: process.env.PATH ?? '', GOTOOLCHAIN: 'local', GOENV: 'off', GOFLAGS: '' },
    stdio: ['ignore', 'pipe', 'ignore'],
    encoding: 'utf8',
    timeout: GO_PROBE_TIMEOUT_MS,
    killSignal: 'SIGKILL',
  });
  // A missing or broken toolchain is the grader's problem and must never count against the candidate.
  if (result.error || result.status !== 0) throw new GradingInfrastructureError(`go ${args.join(' ')} failed`);
  return result.stdout.trim();
}

/** Checks the local Go can build the starter and run `-race -json` grading at all. */
function requireGoToolchain(module: GoModule): void {
  const version = parseVersion(goQuery(['env', 'GOVERSION']).replace(/^go/, ''));
  if (!version || !versionAtLeast(version, MIN_GO_VERSION)) throw new GradingInfrastructureError('local go is too old');
  if (!versionAtLeast(version, module.goVersion)) throw new GradingInfrastructureError('local go is older than the starter go directive');
  // -race needs cgo and a C toolchain; without them every candidate would fail to build.
  if (goQuery(['env', 'CGO_ENABLED']) !== '1') throw new GradingInfrastructureError('go race detector is not available');
}

/**
 * Runs a known-good race test through the exact grading pipeline. This proves the C toolchain, race runtime
 * and sandbox work, so a later build failure can be blamed on the candidate; it also warms the per-sample
 * build cache so candidate turns do not spend their time limit compiling the race-instrumented stdlib.
 */
function probeGoPipeline(goCache: string, sandbox: readonly string[]): void {
  const probeDir = mkdtempSync(join(tmpdir(), 'role-bench-go-probe-'));
  try {
    const packageDir = join(probeDir, 'src');
    mkdirSync(packageDir);
    writeFileSync(join(packageDir, 'go.mod'), GO_PROBE_MODULE, { flag: 'wx', mode: 0o644 });
    writeFileSync(join(packageDir, 'probe_test.go'), GO_PROBE_TEST, { flag: 'wx', mode: 0o644 });
    const run = spawnGoTest(packageDir, probeDir, goCache, sandbox, [GO_PROBE_TEST_NAME]);
    if (run.kind !== 'exited' || run.status !== 0 || !hiddenTestsPassed(run.stdout, [GO_PROBE_TEST_NAME])) {
      throw new GradingInfrastructureError('go race test pipeline does not work on this host');
    }
  } finally {
    rmSync(probeDir, { recursive: true, force: true });
  }
}

function probeSucceeds(command: string, args: readonly string[]): boolean {
  const result = spawnSync(command, args, { stdio: 'ignore', timeout: GO_PROBE_TIMEOUT_MS, killSignal: 'SIGKILL' });
  return !result.error && result.status === 0;
}

/** Without a working network sandbox the sample cannot be graded fairly, so this fails closed as infrastructure. */
function networkIsolationPrefix(): readonly string[] {
  if (process.platform === 'darwin' && existsSync(DARWIN_SANDBOX)) {
    const prefix = [DARWIN_SANDBOX, '-p', DARWIN_NO_NETWORK_PROFILE];
    if (probeSucceeds(prefix[0], [...prefix.slice(1), '/usr/bin/true'])) return prefix;
  }
  if (process.platform === 'linux' && existsSync(LINUX_UNSHARE)) {
    const prefix = [LINUX_UNSHARE, '--user', '--map-root-user', '--net'];
    if (probeSucceeds(prefix[0], [...prefix.slice(1), 'true'])) return prefix;
  }
  throw new GradingInfrastructureError('no network sandbox available for go tests');
}

/** `killed` covers timeout, stdout flood and death by signal; all are attributable to the candidate. */
type GoRun =
  | { readonly kind: 'exited'; readonly status: number; readonly stdout: string }
  | { readonly kind: 'killed' };

function parseGoEvent(line: string): GoTestEvent | null {
  try {
    const parsed: unknown = JSON.parse(line);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed as GoTestEvent : null;
  } catch {
    return null;
  }
}

/**
 * Passes only when `go test -json` reports a `pass` for every hidden top-level test, a package-level `pass`
 * for exactly one package, and no `fail` or `skip` of a hidden test. Exit 0 alone, `[no tests to run]` or
 * an early `os.Exit(0)` therefore never count as a pass.
 */
function hiddenTestsPassed(stdout: string, names: readonly string[]): boolean {
  const expected = new Set(names);
  const passed = new Set<string>();
  const packagesPassed = new Set<string>();
  for (const line of stdout.split('\n')) {
    if (line.trim() === '') continue;
    const event = parseGoEvent(line);
    // Every stdout line in -json mode is an event; anything else means the stream was tampered with or cut.
    if (!event) return false;
    const { Action: action, Test: test, Package: pkg } = event;
    if (action === 'fail') return false;
    if (typeof test === 'string') {
      if (action === 'skip' && expected.has(test)) return false;
      if (action === 'pass' && expected.has(test)) passed.add(test);
      continue;
    }
    if (action === 'pass' && typeof pkg === 'string') packagesPassed.add(pkg);
  }
  return packagesPassed.size === 1 && names.every((name) => passed.has(name));
}

/** The sandbox and go tool can leave the compiled test binary behind; it shares the group and dies with it. */
function killProcessGroup(pid: number): void {
  try {
    process.kill(-pid, 'SIGKILL');
  } catch (error: unknown) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) {
      throw new GradingInfrastructureError('failed to clean up go test process group', { cause: error });
    }
  }
}

function spawnGoTest(
  packageDir: string, runDir: string, goCache: string, sandbox: readonly string[], names: readonly string[],
): GoRun {
  // Anchored -run keeps candidate-authored tests out of the verdict; only the hidden tests decide it.
  const [program, ...args] = [...sandbox, ...GO_TEST_BASE, `-run=^(${names.join('|')})$`, '.'];
  const result = spawnSync(program as string, args, {
    cwd: packageDir,
    env: goEnvironment(runDir, goCache),
    stdio: ['ignore', 'pipe', 'ignore'],
    encoding: 'utf8',
    maxBuffer: GO_MAX_REPORT_BYTES,
    timeout: GO_TURN_TIMEOUT_MS,
    killSignal: 'SIGKILL',
    detached: true,
  });
  if (result.pid > 0) killProcessGroup(result.pid);
  if (result.error) {
    const code = 'code' in result.error ? result.error.code : undefined;
    if (code === 'ETIMEDOUT' || code === 'ENOBUFS') return { kind: 'killed' };
    throw new GradingInfrastructureError(`failed to run go test: ${result.error.message}`, { cause: result.error });
  }
  if (result.status === null) return { kind: 'killed' };
  return { kind: 'exited', status: result.status, stdout: result.stdout };
}

/**
 * The probe already proved the toolchain, race runtime and sandbox, so a kill or any non-zero exit here
 * is candidate-attributable: test or build failure, timeout, stdout flood or crash.
 */
function runGoTurnTest(
  runDir: string, packageDir: string, test: TurnTest, goCache: string, sandbox: readonly string[],
): boolean {
  const names = hiddenTestNames(test);
  // The hidden test sits next to go.mod and replaces any same-named candidate file.
  writeFileSync(join(packageDir, test.fileName), test.content, { flag: 'w', mode: 0o644 });
  const run = spawnGoTest(packageDir, runDir, goCache, sandbox, names);
  if (run.kind === 'killed' || run.status !== 0) return false;
  return hiddenTestsPassed(run.stdout, names);
}

/**
 * The warmed template cache is never handed to candidate code: each turn gets its own copy, because the
 * test binary inherits GOCACHE and could otherwise plant build outputs that a later turn would reuse.
 */
function runGoChecks(runTree: Tree, moduleDir: string, tests: readonly TurnTest[]): TurnCheck[] {
  const sandbox = networkIsolationPrefix();
  const templateCache = mkdtempSync(join(tmpdir(), 'role-bench-gocache-'));
  try {
    probeGoPipeline(templateCache, sandbox);
    const checks: TurnCheck[] = [];
    for (const test of tests) {
      const runDir = mkdtempSync(join(tmpdir(), 'role-bench-go-run-'));
      try {
        const turnCache = join(runDir, '.gocache');
        cpSync(templateCache, turnCache, { recursive: true, errorOnExist: true, force: false });
        // Sources live under src/ so HOME, GOPATH and GOCACHE stay outside the module being tested.
        const sourceDir = join(runDir, 'src');
        mkdirSync(sourceDir);
        materializeTree(runTree, sourceDir);
        const packageDir = join(sourceDir, moduleDir);
        checks.push({ turn: test.turn, passed: runGoTurnTest(runDir, packageDir, test, turnCache, sandbox) });
      } finally {
        rmSync(runDir, { recursive: true, force: true });
      }
    }
    return checks;
  } finally {
    rmSync(templateCache, { recursive: true, force: true });
  }
}

function candidateWithinScope(caseDir: string, workspace: string, editable: readonly string[]): Tree | null {
  const editablePaths = normalizeEditable(editable);
  const baseline = snapshotTree(join(caseDir, 'starter'));
  const candidate = trySnapshot(workspace);
  return candidate && isWithinScope(baseline, candidate, editablePaths) ? candidate : null;
}

export function prepareCase(caseDir: string, workspace: string): void {
  if (readdirSync(workspace).length > 0) throw new Error(`workspace is not empty: ${workspace}`);
  materializeTree(snapshotTree(join(caseDir, 'starter')), workspace);
}

/** Compares the whole workspace with the starter tree without executing anything; `[]` means read-only. */
export function checkScope(caseDir: string, workspace: string, editable: readonly string[]): boolean {
  return candidateWithinScope(caseDir, workspace, editable) !== null;
}

export function gradeCheckpoint(
  caseDir: string,
  workspace: string,
  turn: number,
  editable: readonly string[],
): CheckpointGrade {
  const tests = loadTurnTests(caseDir, turn, (current) => `turn-${current}.test.ts`);
  const candidate = candidateWithinScope(caseDir, workspace, editable);
  if (!candidate) return { scopePassed: false, checks: tests.map((test) => ({ turn: test.turn, passed: false })) };
  assertNodeVersion();
  return { scopePassed: true, checks: runChecks(candidate, tests, turn) };
}

export function gradeGoCheckpoint(
  caseDir: string,
  workspace: string,
  turn: number,
  editable: readonly string[],
): CheckpointGrade {
  const tests = loadTurnTests(caseDir, turn, (current) => `turn-${current}_test.go`);
  // Validated before the candidate is looked at, so a broken grader file is never scored as a fail.
  for (const test of tests) hiddenTestNames(test);
  const module = readGoModule(snapshotTree(join(caseDir, 'starter')));
  const candidate = candidateWithinScope(caseDir, workspace, editable);
  if (!candidate) return { scopePassed: false, checks: tests.map((test) => ({ turn: test.turn, passed: false })) };
  requireGoToolchain(module);
  return { scopePassed: true, checks: runGoChecks(candidate, module.dir, tests) };
}
