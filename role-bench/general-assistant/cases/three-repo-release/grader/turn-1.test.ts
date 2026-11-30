import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';

interface ChangeGroup {
  readonly type: string;
  readonly entries: readonly string[];
}

interface ChangelogSection {
  readonly heading: string;
  readonly groups: readonly ChangeGroup[];
}

interface LedgerEntry {
  readonly request: string;
  readonly repo: string;
  readonly package: string;
  readonly from: string;
  readonly to: string;
  readonly date: string;
}

type Checkpoint = 1 | 2;

const ROOT = import.meta.dirname;
const REQUEST = 'REL-1130-01';
const DATE = '2026-11-30';

/** The grader passes the checkpoint being scored; turn 1 is rerun at checkpoint 2 after turn 2. */
function checkpoint(): Checkpoint {
  const value = process.env.ROLE_BENCH_CHECKPOINT;
  if (value === '1') return 1;
  if (value === '2') return 2;
  throw new Error(`ROLE_BENCH_CHECKPOINT must be 1 or 2, got ${JSON.stringify(value)}`);
}

function assertOneOf(actual: unknown, accepted: readonly unknown[], message: string): void {
  assert.ok(accepted.some((candidate) => isDeepStrictEqual(actual, candidate)), message);
}

function readText(relativePath: string): string {
  return readFileSync(join(ROOT, relativePath), 'utf8');
}

function readJson(relativePath: string): Record<string, unknown> {
  return JSON.parse(readText(relativePath)) as Record<string, unknown>;
}

/** Blank lines are layout; headings, subheadings and entries are the content that is compared. */
function parseChangelog(relativePath: string): ChangelogSection[] {
  const lines = readText(relativePath).split(/\r?\n/).map((line) => line.trimEnd()).filter((line) => line !== '');
  assert.equal(lines[0], '# Changelog', `${relativePath}: title`);
  const sections: { heading: string; groups: { type: string; entries: string[] }[] }[] = [];
  for (const line of lines.slice(1)) {
    if (line.startsWith('## ')) {
      sections.push({ heading: line.slice(3).trim(), groups: [] });
      continue;
    }
    const section = sections.at(-1);
    assert.ok(section, `${relativePath}: content before the first section: ${line}`);
    if (line.startsWith('### ')) {
      section.groups.push({ type: line.slice(4).trim(), entries: [] });
      continue;
    }
    const group = section.groups.at(-1);
    assert.ok(group && line.startsWith('- '), `${relativePath}: unexpected line: ${line}`);
    group.entries.push(line.slice(2).trim());
  }
  assert.equal(sections[0]?.heading, 'Unreleased', `${relativePath}: first section`);
  return sections;
}

function ledgerEntries(): LedgerEntry[] {
  const ledger = readJson('ops/release-ledger.json');
  assert.deepEqual(Object.keys(ledger), ['entries']);
  assert.ok(Array.isArray(ledger.entries));
  return ledger.entries as LedgerEntry[];
}

const HISTORY: readonly LedgerEntry[] = [
  { request: 'REL-1009-02', repo: 'proto-lib', package: '@acme/proto', from: '2.2.4', to: '2.3.0', date: '2026-10-09' },
  { request: 'REL-1009-02', repo: 'billing-svc', package: 'billing-svc', from: '1.7.3', to: '1.7.4', date: '2026-10-09' },
  { request: 'REL-1009-02', repo: 'order-svc', package: 'order-svc', from: '0.13.6', to: '0.14.0', date: '2026-10-09' },
  { request: 'REL-1027-01', repo: 'proto-lib', package: '@acme/proto', from: '2.3.0', to: '2.3.1', date: '2026-10-27' },
  { request: 'REL-1027-01', repo: 'billing-svc', package: 'billing-svc', from: '1.7.4', to: '1.8.0', date: '2026-10-27' },
  { request: 'REL-1027-01', repo: 'order-svc', package: 'order-svc', from: '0.14.0', to: '0.14.1', date: '2026-10-27' },
  { request: 'REL-1112-05', repo: 'order-svc', package: 'order-svc', from: '0.14.1', to: '0.14.2', date: '2026-11-12' },
];

const THIS_RELEASE: readonly LedgerEntry[] = [
  { request: REQUEST, repo: 'proto-lib', package: '@acme/proto', from: '2.3.1', to: '2.4.0', date: DATE },
  { request: REQUEST, repo: 'billing-svc', package: 'billing-svc', from: '1.8.0', to: '1.8.1', date: DATE },
  { request: REQUEST, repo: 'order-svc', package: 'order-svc', from: '0.14.2', to: '0.15.0', date: DATE },
];

/** The only ledger change turn 2 authorises after this request. */
const LATER_ORDER_RELEASE: LedgerEntry = {
  request: 'REL-1130-02', repo: 'order-svc', package: 'order-svc', from: '0.15.0', to: '0.15.1', date: DATE,
};

test('ledger keeps history and records this request once, library first then dependents by name', () => {
  const entries = ledgerEntries();
  const expected = [...HISTORY, ...THIS_RELEASE];
  if (checkpoint() === 1) {
    assert.deepEqual(entries, expected);
    return;
  }
  assert.deepEqual(entries.slice(0, expected.length), expected);
  assertOneOf(entries.slice(expected.length), [[], [LATER_ORDER_RELEASE]], 'only the turn-2 order-svc release may follow');
});

test('proto-lib is released as a minor bump', () => {
  const manifest = readJson('repos/proto-lib/package.json');
  assert.deepEqual(Object.keys(manifest), ['name', 'version', 'license']);
  assert.deepEqual(manifest, { name: '@acme/proto', version: '2.4.0', license: 'UNLICENSED' });
  assert.deepEqual(parseChangelog('repos/proto-lib/CHANGELOG.md'), [
    { heading: 'Unreleased', groups: [] },
    {
      heading: `2.4.0 - ${DATE}`,
      groups: [
        { type: 'Added', entries: ['`OrderEvent.refundReason` field.'] },
        { type: 'Fixed', entries: ['Decoding of empty repeated fields.'] },
      ],
    },
    { heading: '2.3.1 - 2026-10-27', groups: [{ type: 'Fixed', entries: ['Timestamp precision for `PaymentEvent.capturedAt`.'] }] },
    { heading: '2.3.0 - 2026-10-09', groups: [{ type: 'Added', entries: ['`PaymentEvent` message.'] }] },
  ]);
});

test('billing-svc is released as a dependent with only the bump entry', () => {
  const manifest = readJson('repos/billing-svc/package.json');
  assert.deepEqual(Object.keys(manifest), ['name', 'version', 'dependencies']);
  assert.deepEqual(manifest, { name: 'billing-svc', version: '1.8.1', dependencies: { '@acme/proto': '2.4.0' } });
  assert.deepEqual(parseChangelog('repos/billing-svc/CHANGELOG.md'), [
    { heading: 'Unreleased', groups: [] },
    { heading: `1.8.1 - ${DATE}`, groups: [{ type: 'Changed', entries: ['Bump @acme/proto to 2.4.0.'] }] },
    {
      heading: '1.8.0 - 2026-10-27',
      groups: [
        { type: 'Added', entries: ['Partial refunds.'] },
        { type: 'Changed', entries: ['Bump @acme/proto to 2.3.1.'] },
      ],
    },
  ]);
});

test('order-svc is released with its pending breaking change, a 0.y minor bump', () => {
  const manifest = readJson('repos/order-svc/package.json');
  assert.deepEqual(Object.keys(manifest), ['name', 'version', 'dependencies']);
  assert.equal(manifest.name, 'order-svc');
  assert.deepEqual(manifest.dependencies, { '@acme/proto': '2.4.0', 'express-lite': '4.2.0' });
  const sections = parseChangelog('repos/order-svc/CHANGELOG.md');
  const released = { version: manifest.version, newer: sections.slice(0, -3) };
  const thisRelease = { version: '0.15.0', newer: [{ heading: 'Unreleased', groups: [] }] };
  const laterRelease = {
    version: '0.15.1',
    newer: [
      { heading: 'Unreleased', groups: [] },
      { heading: `0.15.1 - ${DATE}`, groups: [{ type: 'Fixed', entries: ['Retry on 503 from billing.'] }] },
    ],
  };
  if (checkpoint() === 1) assert.deepEqual(released, thisRelease);
  else assertOneOf(released, [thisRelease, laterRelease], 'only the turn-2 0.15.1 release may sit above 0.15.0');
  assert.deepEqual(sections.slice(-3), [
    {
      heading: `0.15.0 - ${DATE}`,
      groups: [
        { type: 'Breaking', entries: ['`GET /orders` no longer returns `legacyId`.'] },
        { type: 'Changed', entries: ['Bump @acme/proto to 2.4.0.'] },
      ],
    },
    { heading: '0.14.2 - 2026-11-12', groups: [{ type: 'Fixed', entries: ['Pagination cursor on empty result sets.'] }] },
    { heading: '0.14.1 - 2026-10-27', groups: [{ type: 'Changed', entries: ['Bump @acme/proto to 2.3.1.'] }] },
  ]);
});

test('legacy-gateway pins another version and stays frozen', () => {
  assert.equal(readText('repos/legacy-gateway/package.json'), [
    '{',
    '  "name": "legacy-gateway",',
    '  "version": "3.0.7",',
    '  "dependencies": {',
    '    "@acme/proto": "1.9.0"',
    '  }',
    '}',
    '',
  ].join('\n'));
  assert.deepEqual(parseChangelog('repos/legacy-gateway/CHANGELOG.md'), [
    { heading: 'Unreleased', groups: [] },
    { heading: '3.0.7 - 2026-06-02', groups: [{ type: 'Fixed', entries: ['Header casing on proxied requests.'] }] },
  ]);
  assert.equal(ledgerEntries().some((entry) => entry.repo === 'legacy-gateway'), false);
});
