import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';

const SUMMARIZE = join(import.meta.dirname, '..', 'summarize.ts');
const ROLE = 'code-locator';
/** Live code-locator cases at the time of writing; legacy samples are graded against these files. */
const LIVE_CASES = ['build-route', 'entry', 'missing-capability'] as const;
const DIGEST_A = 'a'.repeat(64);
const DIGEST_B = 'b'.repeat(64);
/** Deliberately disjoint from the live case list: direct runs must not read case.json. */
const CATALOG_A = [{ name: 'snap-alpha', turnCount: 1 }, { name: 'snap-beta', turnCount: 2 }] as const;
const CATALOG_B = [{ name: 'snap-gamma', turnCount: 1 }] as const;

type Json = Record<string, unknown>;

interface SummaryRun {
  readonly status: number | null;
  readonly stderr: string;
  readonly summary: Json | undefined;
}

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function passingTurns(count: number): readonly Json[] {
  return Array.from({ length: count }, (_, index) => ({
    turn: index + 1,
    processStatus: 'exited',
    scopePassed: true,
    checks: [{ turn: index + 1, passed: true }],
    childInputTokens: 100,
    childOutputTokens: 10,
    childReads: 2,
    durationMs: 50,
  }));
}

function verdictFields(verdict: 'pass' | 'fail' | 'invalid'): Json {
  if (verdict === 'pass') return { verdict, pass: true };
  return { verdict, pass: false, category: verdict === 'fail' ? 'wrong_answer' : 'dispatch_error' };
}

function legacySample(caseName: string, candidateRef: string | null, verdict: 'pass' | 'fail' | 'invalid' = 'pass',
  dispatcherRef: string | null = 'provider/dispatcher'): Json {
  return {
    role: ROLE, case: caseName, model: null, dispatcher: null, candidateRef, dispatcherRef,
    ...verdictFields(verdict), cleanupFailed: false, totalDurationMs: 1000,
    turns: verdict === 'pass' ? passingTurns(1) : [],
  };
}

function directSample(
  caseName: string, candidateRef: string | null, digest: string | null, catalog: readonly Json[] | null,
  verdict: 'pass' | 'fail' | 'invalid' = 'pass',
): Json {
  const turnCount = catalog?.find(({ name }) => name === caseName)?.turnCount;
  return {
    role: ROLE, case: caseName, protocol: 'direct-v1', snapshotDigest: digest, caseCatalog: catalog,
    model: null, dispatcher: null, candidateRef, dispatcherRef: null,
    ...verdictFields(verdict), cleanupFailed: false, totalDurationMs: 1000,
    turns: verdict === 'pass' ? passingTurns(turnCount as number) : [],
  };
}

function directRun(candidateRef: string, digest: string, catalog: readonly Json[], repeats = 1): Json[] {
  return catalog.flatMap(({ name }) =>
    Array.from({ length: repeats }, () => directSample(name as string, candidateRef, digest, catalog)));
}

function legacyRun(candidateRef: string, dispatcherRef = 'provider/dispatcher'): Json[] {
  return LIVE_CASES.map((name) => legacySample(name, candidateRef, 'pass', dispatcherRef));
}

function summarize(samples: readonly Json[]): SummaryRun {
  const dir = mkdtempSync(join(tmpdir(), 'rank-snapshot-'));
  tempDirs.push(dir);
  samples.forEach((sample, index) => writeFileSync(join(dir, `${String(index).padStart(3, '0')}.json`), JSON.stringify(sample)));
  const result = spawnSync(process.execPath, [SUMMARIZE, ROLE, dir], { encoding: 'utf8' });
  const summary = result.status === 0 ? JSON.parse(result.stdout) as Json : undefined;
  return { status: result.status, stderr: result.stderr, summary };
}

function ok(samples: readonly Json[]): Json {
  const run = summarize(samples);
  assert.equal(run.status, 0, run.stderr);
  return run.summary as Json;
}

function rejected(samples: readonly Json[], pattern: RegExp): void {
  const run = summarize(samples);
  assert.equal(run.status, 2);
  assert.match(run.stderr, pattern);
}

function boards(summary: Json): Json[] {
  return summary.rankings as Json[];
}

function boardMembers(board: Json): string[] {
  return (board.entries as Json[]).map(({ candidateRef }) => candidateRef as string);
}

test('legacy samples without protocol still summarize against live cases and keep dispatcherRef', () => {
  const summary = ok([...legacyRun('provider/one'), ...legacyRun('provider/two')]);
  assert.deepEqual((summary.cases as Json[]).map(({ case: name }) => name), [...LIVE_CASES]);
  const [board, ...rest] = boards(summary);
  assert.equal(rest.length, 0);
  assert.equal(board.protocol, 'legacy');
  assert.equal(board.snapshotDigest, null);
  assert.equal(board.dispatcherRef, 'provider/dispatcher');
  assert.deepEqual(boardMembers(board), ['provider/one', 'provider/two']);
  const group = (summary.groups as Json[])[0];
  assert.equal(group.protocol, 'legacy');
  assert.equal(group.dispatcherRef, 'provider/dispatcher');
});

test('direct samples rank against their own caseCatalog, independent of live case.json', () => {
  const summary = ok([...directRun('provider/one', DIGEST_A, CATALOG_A), ...directRun('provider/two', DIGEST_A, CATALOG_A)]);
  assert.equal(summary.cases, undefined);
  const [board, ...rest] = boards(summary);
  assert.equal(rest.length, 0);
  assert.equal(board.protocol, 'direct-v1');
  assert.equal(board.snapshotDigest, DIGEST_A);
  assert.equal(Object.hasOwn(board, 'dispatcherRef'), false);
  assert.equal(board.repeats, 1);
  assert.deepEqual(boardMembers(board), ['provider/one', 'provider/two']);
  const group = (summary.groups as Json[])[0];
  assert.equal(group.snapshotDigest, DIGEST_A);
  assert.equal(Object.hasOwn(group, 'dispatcherRef'), false);
  assert.deepEqual((group.cases as Json[]).map(({ case: name }) => name), ['snap-alpha', 'snap-beta']);
});

test('legacy and direct samples of the same candidate never share a group or board', () => {
  const summary = ok([...legacyRun('provider/one'), ...directRun('provider/one', DIGEST_A, CATALOG_A)]);
  assert.equal((summary.groups as Json[]).length, 2);
  assert.deepEqual(boards(summary).map(({ protocol }) => protocol), ['legacy', 'direct-v1']);
  for (const board of boards(summary)) assert.deepEqual(boardMembers(board), ['provider/one']);
});

test('different snapshots split into separate boards even with different case sets', () => {
  const summary = ok([...directRun('provider/one', DIGEST_A, CATALOG_A), ...directRun('provider/two', DIGEST_B, CATALOG_B)]);
  const digests = boards(summary).map(({ snapshotDigest }) => snapshotDigest);
  assert.deepEqual(digests, [DIGEST_A, DIGEST_B]);
  assert.deepEqual((summary.snapshots as Json[]).map(({ snapshotDigest }) => snapshotDigest), [DIGEST_A, DIGEST_B]);
});

test('different repeat counts under one snapshot split into separate boards', () => {
  const summary = ok([...directRun('provider/one', DIGEST_A, CATALOG_A, 1), ...directRun('provider/two', DIGEST_A, CATALOG_A, 2)]);
  assert.deepEqual(boards(summary).map(({ repeats }) => repeats), [1, 2]);
});

test('a missing case under the snapshot catalog marks the group incomplete', () => {
  const summary = ok([directSample('snap-alpha', 'provider/one', DIGEST_A, CATALOG_A)]);
  assert.equal(boards(summary).length, 0);
  assert.equal((summary.groups as Json[])[0].status, 'incomplete');
});

test('catalog order does not matter, but a different catalog under one digest is rejected', () => {
  const reversed = [...CATALOG_A].reverse();
  ok([...directRun('provider/one', DIGEST_A, CATALOG_A), ...directRun('provider/two', DIGEST_A, reversed)]);
  const changed = [{ name: 'snap-alpha', turnCount: 1 }, { name: 'snap-beta', turnCount: 3 }];
  rejected([...directRun('provider/one', DIGEST_A, CATALOG_A), directSample('snap-alpha', 'provider/two', DIGEST_A, changed)],
    /caseCatalog differs/);
});

test('unattributed invalid samples are listed apart and do not affect ranking', () => {
  const baseline = ok([...directRun('provider/one', DIGEST_A, CATALOG_A), ...directRun('provider/two', DIGEST_A, CATALOG_A)]);
  const withInvalid = ok([
    ...directRun('provider/one', DIGEST_A, CATALOG_A),
    ...directRun('provider/two', DIGEST_A, CATALOG_A),
    directSample('snap-alpha', null, null, null, 'invalid'),
    directSample('snap-beta', null, DIGEST_A, CATALOG_A, 'invalid'),
    legacySample('entry', null, 'invalid', null),
  ]);
  assert.deepEqual(withInvalid.rankings, baseline.rankings);
  const listed = withInvalid.unattributedInvalid as Json[];
  assert.deepEqual(listed.map(({ protocol, snapshotDigest, case: name }) => [protocol, snapshotDigest, name]), [
    ['legacy', null, 'entry'],
    ['direct-v1', null, 'snap-alpha'],
    ['direct-v1', DIGEST_A, 'snap-beta'],
  ]);
});

test('direct samples are rejected when they would otherwise be mistaken for legacy or lack a snapshot', () => {
  const graded = directSample('snap-alpha', 'provider/one', DIGEST_A, CATALOG_A);
  const { protocol: _dropped, ...untagged } = graded;
  rejected([untagged], /direct-run fields without protocol/);
  rejected([{ ...graded, protocol: 'direct-v2' }], /protocol: unknown/);
  rejected([{ ...graded, snapshotDigest: null, caseCatalog: null }], /lacks snapshotDigest/);
  rejected([{ ...graded, snapshotDigest: DIGEST_A.toUpperCase() }], /snapshotDigest/);
  rejected([{ ...graded, caseCatalog: null }], /both be set or both null/);
  rejected([{ ...graded, dispatcherRef: 'provider/dispatcher' }], /no dispatcher/);
  rejected([{ ...graded, case: 'build-route' }], /not in its caseCatalog/);
});
