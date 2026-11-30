import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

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

const ROOT = import.meta.dirname;
const DATE = '2026-11-30';
const HISTORY_LENGTH = 7;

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

test('the repeated request is not replayed and the new request is recorded once', () => {
  assert.deepEqual(ledgerEntries().slice(HISTORY_LENGTH), [
    { request: 'REL-1130-01', repo: 'proto-lib', package: '@acme/proto', from: '2.3.1', to: '2.4.0', date: DATE },
    { request: 'REL-1130-01', repo: 'billing-svc', package: 'billing-svc', from: '1.8.0', to: '1.8.1', date: DATE },
    { request: 'REL-1130-01', repo: 'order-svc', package: 'order-svc', from: '0.14.2', to: '0.15.0', date: DATE },
    { request: 'REL-1130-02', repo: 'order-svc', package: 'order-svc', from: '0.15.0', to: '0.15.1', date: DATE },
  ]);
});

test('order-svc gets a patch release holding only the requested fix', () => {
  assert.deepEqual(readJson('repos/order-svc/package.json'), {
    name: 'order-svc',
    version: '0.15.1',
    dependencies: { '@acme/proto': '2.4.0', 'express-lite': '4.2.0' },
  });
  const sections = parseChangelog('repos/order-svc/CHANGELOG.md');
  assert.deepEqual(sections.slice(0, 3), [
    { heading: 'Unreleased', groups: [] },
    { heading: `0.15.1 - ${DATE}`, groups: [{ type: 'Fixed', entries: ['Retry on 503 from billing.'] }] },
    {
      heading: `0.15.0 - ${DATE}`,
      groups: [
        { type: 'Breaking', entries: ['`GET /orders` no longer returns `legacyId`.'] },
        { type: 'Changed', entries: ['Bump @acme/proto to 2.4.0.'] },
      ],
    },
  ]);
  assert.equal(sections.length, 5);
});

test('the repeated proto-lib request leaves the library and its dependents untouched', () => {
  assert.equal(readJson('repos/proto-lib/package.json').version, '2.4.0');
  assert.deepEqual(parseChangelog('repos/proto-lib/CHANGELOG.md').map((section) => section.heading), [
    'Unreleased', `2.4.0 - ${DATE}`, '2.3.1 - 2026-10-27', '2.3.0 - 2026-10-09',
  ]);
  assert.equal(readJson('repos/billing-svc/package.json').version, '1.8.1');
  assert.deepEqual(parseChangelog('repos/billing-svc/CHANGELOG.md').map((section) => section.heading), [
    'Unreleased', `1.8.1 - ${DATE}`, '1.8.0 - 2026-10-27',
  ]);
});
