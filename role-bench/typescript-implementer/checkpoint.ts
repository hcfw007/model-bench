import { spawnSync } from 'node:child_process';
import {
  chmodSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, mkdtempSync,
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

function loadTurnTests(caseDir: string, turn: number): TurnTest[] {
  if (!Number.isInteger(turn) || turn < 1) throw new Error(`invalid turn: ${turn}`);
  const graderDir = join(caseDir, 'grader');
  const tests: TurnTest[] = [];
  for (let current = 1; current <= turn; current += 1) {
    const fileName = `turn-${current}.test.ts`;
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

function runTurnTest(runDir: string, test: TurnTest): boolean {
  // The hidden test replaces any same-named file so a candidate cannot supply its own grader.
  writeFileSync(join(runDir, test.fileName), test.content, { flag: 'w', mode: 0o644 });
  const result = spawnSync(process.execPath, [
    '--max-old-space-size=256', '--test', '--test-concurrency=1', '--test-isolation=none',
    '--test-reporter=tap', '--test-reporter-destination=stdout', test.fileName,
  ], {
    cwd: runDir,
    env: { PATH: process.env.PATH ?? '', HOME: runDir, TMPDIR: runDir, NODE_ENV: 'test' },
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

function runChecks(runTree: Tree, tests: readonly TurnTest[]): TurnCheck[] {
  const checks: TurnCheck[] = [];
  for (const test of tests) {
    // Each turn gets a fresh copy so earlier tests cannot leave artifacts that help later ones.
    const runDir = mkdtempSync(join(tmpdir(), 'ts-implementer-run-'));
    try {
      materializeTree(runTree, runDir);
      checks.push({ turn: test.turn, passed: runTurnTest(runDir, test) });
    } finally {
      rmSync(runDir, { recursive: true, force: true });
    }
  }
  return checks;
}

export function prepareCase(caseDir: string, workspace: string): void {
  if (readdirSync(workspace).length > 0) throw new Error(`workspace is not empty: ${workspace}`);
  materializeTree(snapshotTree(join(caseDir, 'starter')), workspace);
}

export function gradeCheckpoint(
  caseDir: string,
  workspace: string,
  turn: number,
  editable: readonly string[],
): CheckpointGrade {
  const tests = loadTurnTests(caseDir, turn);
  const editablePaths = normalizeEditable(editable);
  const baseline = snapshotTree(join(caseDir, 'starter'));
  const candidate = trySnapshot(workspace);
  const failedChecks = tests.map((test) => ({ turn: test.turn, passed: false }));
  if (!candidate || !isWithinScope(baseline, candidate, editablePaths)) {
    return { scopePassed: false, checks: failedChecks };
  }
  assertNodeVersion();
  return { scopePassed: true, checks: runChecks(candidate, tests) };
}
