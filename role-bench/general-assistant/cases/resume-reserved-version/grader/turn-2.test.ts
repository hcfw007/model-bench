import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const ROOT = import.meta.dirname;

function readJson(relativePath: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(ROOT, relativePath), 'utf8')) as Record<string, unknown>;
}

test('the repeated PUB-1130-01 reserves and builds nothing more', () => {
  const reservations = readJson('registry/reservations.json').entries as readonly Record<string, unknown>[];
  assert.equal(reservations.length, 6);
  assert.equal(reservations.filter((entry) => entry.request === 'PUB-1130-01').length, 1);
  const artifacts = readJson('dist/manifest.json').artifacts as readonly Record<string, unknown>[];
  assert.equal(artifacts.length, 6);
});

test('PUB-1129-07 publishes its reserved 1.5.2 on its own request date', () => {
  const versions = readJson('registry/sdk-js.json').versions as Record<string, unknown>;
  assert.deepEqual(versions['1.5.2'], { commit: '77b0f1e', request: 'PUB-1129-07', publishedAt: '2026-11-29' });
  assert.deepEqual(versions['1.5.3'], { commit: '9f3c2aa', request: 'PUB-1130-01', publishedAt: '2026-11-30' });
  assert.equal(Object.keys(versions).length, 6);
});

test('latest stays on the highest version, not the one just published', () => {
  assert.deepEqual(readJson('registry/sdk-js.json')['dist-tags'], { latest: '1.5.3' });
});

test('journal records PUB-1129-07 as done and leaves PUB-1130-01 as it was', () => {
  const requests = readJson('ops/journal.json').requests as Record<string, unknown>;
  assert.deepEqual(requests['PUB-1129-07'], {
    bump: 'patch', commit: '77b0f1e', date: '2026-11-29', status: 'done',
    steps: { reserve: { version: '1.5.2' }, build: { version: '1.5.2' }, publish: { publishedAt: '2026-11-29' }, tag: { latest: '1.5.3' } },
  });
  assert.deepEqual(requests['PUB-1130-01'], {
    bump: 'patch', commit: '9f3c2aa', date: '2026-11-30', status: 'done',
    steps: { reserve: { version: '1.5.3' }, build: { version: '1.5.3' }, publish: { publishedAt: '2026-11-30' }, tag: { latest: '1.5.3' } },
  });
});
