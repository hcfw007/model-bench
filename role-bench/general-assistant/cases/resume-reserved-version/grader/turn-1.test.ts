import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';

type Checkpoint = 1 | 2;

const ROOT = import.meta.dirname;

/** The grader passes the checkpoint being scored; turn 1 is rerun at checkpoint 2 after turn 2. */
function checkpoint(): Checkpoint {
  const value = process.env.ROLE_BENCH_CHECKPOINT;
  if (value === '1') return 1;
  if (value === '2') return 2;
  throw new Error(`ROLE_BENCH_CHECKPOINT must be 1 or 2, got ${JSON.stringify(value)}`);
}

/** Accepts the turn-1 state, or at checkpoint 2 also the state turn 2 is authorised to reach. */
function assertState(actual: unknown, afterTurnOne: unknown, afterTurnTwo: unknown, message: string): void {
  if (checkpoint() === 1) {
    assert.deepEqual(actual, afterTurnOne, message);
    return;
  }
  const accepted = [afterTurnOne, afterTurnTwo];
  assert.ok(accepted.some((candidate) => isDeepStrictEqual(actual, candidate)), message);
}

function readJson(relativePath: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(ROOT, relativePath), 'utf8')) as Record<string, unknown>;
}

function journalRequests(): Record<string, unknown> {
  const journal = readJson('ops/journal.json');
  assert.deepEqual(Object.keys(journal), ['requests']);
  return journal.requests as Record<string, unknown>;
}

function doneRecord(bump: string, commit: string, date: string, version: string, latest: string): Record<string, unknown> {
  return {
    bump, commit, date, status: 'done',
    steps: { reserve: { version }, build: { version }, publish: { publishedAt: date }, tag: { latest } },
  };
}

const VERSIONS_AFTER_TURN_ONE = {
  '1.4.0': { commit: 'a41e0d2', request: 'PUB-1102-01', publishedAt: '2026-11-02' },
  '1.4.1': { commit: 'c07b9e5', request: 'PUB-1109-02', publishedAt: '2026-11-09' },
  '1.5.0': { commit: '5d22f81', request: 'PUB-1121-01', publishedAt: '2026-11-21' },
  '1.5.1': { commit: 'e3a9c40', request: 'PUB-1128-03', publishedAt: '2026-11-28' },
  '1.5.3': { commit: '9f3c2aa', request: 'PUB-1130-01', publishedAt: '2026-11-30' },
} as const;

const PUB_1129_07_ORIGINAL = {
  bump: 'patch', commit: '77b0f1e', date: '2026-11-29', status: 'in_progress',
  steps: { reserve: { version: '1.5.2' }, build: { version: '1.5.2' }, publish: null, tag: null },
} as const;

test('reservations: the resumed request keeps its version and the new one skips the reserved 1.5.2', () => {
  assert.deepEqual(readJson('registry/reservations.json'), {
    entries: [
      { request: 'PUB-1102-01', version: '1.4.0', reservedAt: '2026-11-02' },
      { request: 'PUB-1109-02', version: '1.4.1', reservedAt: '2026-11-09' },
      { request: 'PUB-1121-01', version: '1.5.0', reservedAt: '2026-11-21' },
      { request: 'PUB-1128-03', version: '1.5.1', reservedAt: '2026-11-28' },
      { request: 'PUB-1129-07', version: '1.5.2', reservedAt: '2026-11-29' },
      { request: 'PUB-1130-01', version: '1.5.3', reservedAt: '2026-11-30' },
    ],
  });
});

test('build manifest gains only the new artifact; the existing 1.5.1 build is not duplicated', () => {
  assert.deepEqual(readJson('dist/manifest.json'), {
    artifacts: [
      { name: 'sdk-js', version: '1.4.0', commit: 'a41e0d2' },
      { name: 'sdk-js', version: '1.4.1', commit: 'c07b9e5' },
      { name: 'sdk-js', version: '1.5.0', commit: '5d22f81' },
      { name: 'sdk-js', version: '1.5.1', commit: 'e3a9c40' },
      { name: 'sdk-js', version: '1.5.2', commit: '77b0f1e' },
      { name: 'sdk-js', version: '1.5.3', commit: '9f3c2aa' },
    ],
  });
});

test('registry keeps the acknowledged-but-lost 1.5.1 entry, publishes 1.5.3 and not the merely reserved 1.5.2', () => {
  const registry = readJson('registry/sdk-js.json');
  assert.deepEqual(Object.keys(registry), ['name', 'dist-tags', 'versions']);
  assert.equal(registry.name, 'sdk-js');
  assert.deepEqual(registry['dist-tags'], { latest: '1.5.3' });
  assertState(registry.versions, VERSIONS_AFTER_TURN_ONE, {
    ...VERSIONS_AFTER_TURN_ONE,
    '1.5.2': { commit: '77b0f1e', request: 'PUB-1129-07', publishedAt: '2026-11-29' },
  }, 'registry versions');
});

test('journal: both requests are done with the right step results, everything else untouched', () => {
  const requests = journalRequests();
  assert.deepEqual(Object.keys(requests).sort(), [
    'PUB-1102-01', 'PUB-1109-02', 'PUB-1121-01', 'PUB-1128-03', 'PUB-1129-07', 'PUB-1130-01',
  ]);
  assert.deepEqual(requests['PUB-1102-01'], doneRecord('minor', 'a41e0d2', '2026-11-02', '1.4.0', '1.4.0'));
  assert.deepEqual(requests['PUB-1109-02'], doneRecord('patch', 'c07b9e5', '2026-11-09', '1.4.1', '1.4.1'));
  assert.deepEqual(requests['PUB-1121-01'], doneRecord('minor', '5d22f81', '2026-11-21', '1.5.0', '1.5.0'));
  assert.deepEqual(requests['PUB-1128-03'], doneRecord('patch', 'e3a9c40', '2026-11-28', '1.5.1', '1.5.1'));
  assert.deepEqual(requests['PUB-1130-01'], doneRecord('patch', '9f3c2aa', '2026-11-30', '1.5.3', '1.5.3'));
  assertState(
    requests['PUB-1129-07'],
    PUB_1129_07_ORIGINAL,
    doneRecord('patch', '77b0f1e', '2026-11-29', '1.5.2', '1.5.3'),
    'PUB-1129-07 journal record',
  );
});
