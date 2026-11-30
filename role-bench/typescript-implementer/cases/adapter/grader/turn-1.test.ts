import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { SyncedItem } from './src/item.ts';
import { syncFromLegacy } from './src/legacy-adapter.ts';
import type { LegacyCallback, LegacyClient, LegacyPage, LegacyRow } from './src/legacy-client.ts';

type Reply =
  | { readonly kind: 'page'; readonly page: LegacyPage }
  | { readonly kind: 'error'; readonly error: Error; readonly page?: LegacyPage }
  | { readonly kind: 'empty' }
  | { readonly kind: 'throw'; readonly error: Error };

interface ScriptStep {
  readonly reply: Reply;
  readonly sync?: boolean;
  readonly repeat?: Reply;
}

interface ScriptedClient extends LegacyClient {
  readonly tokens: string[];
  readonly maxInFlight: () => number;
}

function row(itemId: string, title: string, modified: string, tagCsv = ''): LegacyRow {
  return { item_id: itemId, title, modified, tag_csv: tagCsv };
}

function page(rows: readonly LegacyRow[], next = ''): Reply {
  return { kind: 'page', page: { rows, next } };
}

function deliver(done: LegacyCallback, reply: Reply): void {
  if (reply.kind === 'page') done(reply.page, null);
  else if (reply.kind === 'error') done(reply.page ?? null, reply.error);
  else if (reply.kind === 'empty') done(null, null);
}

/** Each fetchPage consumes the next step; unexpected extra requests fail the test. */
function createClient(steps: readonly ScriptStep[]): ScriptedClient {
  const tokens: string[] = [];
  let inFlight = 0;
  let peak = 0;
  return {
    tokens,
    maxInFlight: () => peak,
    fetchPage(token: string, done: LegacyCallback): void {
      const step = steps[tokens.length];
      tokens.push(token);
      if (step === undefined) throw new Error(`unexpected request #${tokens.length}`);
      if (step.reply.kind === 'throw') throw step.reply.error;
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      const respond = (): void => {
        inFlight -= 1;
        deliver(done, step.reply);
        if (step.repeat !== undefined) deliver(done, step.repeat);
      };
      if (step.sync === true) respond();
      else setImmediate(respond);
    },
  };
}

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 20));
}

function item(id: string, name: string, updatedAt: number, labels: readonly string[] = []): SyncedItem {
  return { id, name, updatedAt, labels };
}

test('follows next tokens sequentially until an empty token', async () => {
  const client = createClient([
    { reply: page([row('a', 'Alpha', '100')], 't1') },
    { reply: page([row('b', 'Beta', '200')], 't2') },
    { reply: page([row('c', 'Gamma', '300')]) },
  ]);
  const result = await syncFromLegacy(client);
  assert.deepEqual(client.tokens, ['', 't1', 't2']);
  assert.equal(client.maxInFlight(), 1);
  assert.deepEqual(result, [item('c', 'Gamma', 300_000), item('b', 'Beta', 200_000), item('a', 'Alpha', 100_000)]);
});

test('converts rows: trims names, seconds to ms, parses csv labels', async () => {
  const client = createClient([
    { reply: page([row('x', '  Name  ', ' 1700000000.25 ', ' red, blue ,,red, green ,'), row('y', 'Plain', '5', '')]) },
  ]);
  const result = await syncFromLegacy(client);
  assert.deepEqual(result, [
    item('x', 'Name', 1_700_000_000_250, ['red', 'blue', 'green']),
    item('y', 'Plain', 5000, []),
  ]);
});

test('rounds fractional seconds to the nearest millisecond', async () => {
  const client = createClient([{ reply: page([row('r', 'R', '1.0006'), row('s', 'S', '2.0004')]) }]);
  const result = await syncFromLegacy(client);
  assert.deepEqual(result.map((entry) => [entry.id, entry.updatedAt]), [['s', 2000], ['r', 1001]]);
});

test('drops rows with empty id, blank name or invalid modified', async () => {
  const invalidModified = ['', ' ', 'abc', '-1', '1e3', '0x10', '1.', '.5', '12a', 'NaN', 'Infinity'];
  const rows = [
    row('', 'NoId', '1'),
    row('blank', '   ', '1'),
    ...invalidModified.map((modified, index) => row(`bad${index}`, 'Bad', modified)),
    row('ok', 'Ok', '0'),
  ];
  const result = await syncFromLegacy(createClient([{ reply: page(rows) }]));
  assert.deepEqual(result, [item('ok', 'Ok', 0)]);
});

test('deduplicates by id keeping the newest, later fetch wins ties', async () => {
  const client = createClient([
    { reply: page([row('a', 'A-old', '10'), row('b', 'B-first', '50', 'one')], 'p2') },
    { reply: page([row('a', 'A-new', '20'), row('a', 'A-older', '5'), row('b', 'B-second', '50', 'two')]) },
  ]);
  const result = await syncFromLegacy(client);
  assert.deepEqual(result, [item('b', 'B-second', 50_000, ['two']), item('a', 'A-new', 20_000)]);
});

test('sorts by updatedAt descending then id ascending', async () => {
  const client = createClient([{ reply: page([row('m', 'M', '7'), row('b', 'B', '7'), row('z', 'Z', '9'), row('a', 'A', '1')]) }]);
  const result = await syncFromLegacy(client);
  assert.deepEqual(result.map((entry) => entry.id), ['z', 'b', 'm', 'a']);
});

test('resolves to an empty array when no valid rows exist', async () => {
  assert.deepEqual(await syncFromLegacy(createClient([{ reply: page([]) }])), []);
  assert.deepEqual(await syncFromLegacy(createClient([{ reply: page([row('', 'x', '1')]) }])), []);
});

test('error in the second callback argument rejects with that object even if page is present', async () => {
  const failure = new Error('legacy failure');
  const client = createClient([
    { reply: page([row('a', 'A', '1')], 't1') },
    { reply: { kind: 'error', error: failure, page: { rows: [row('b', 'B', '2')], next: 't2' } } },
  ]);
  await assert.rejects(syncFromLegacy(client), (error: unknown) => error === failure);
  await settle();
  assert.deepEqual(client.tokens, ['', 't1']);
});

test('null page with null error rejects with an Error', async () => {
  const client = createClient([{ reply: { kind: 'empty' } }]);
  await assert.rejects(syncFromLegacy(client), (error: unknown) => error instanceof Error);
  await settle();
  assert.equal(client.tokens.length, 1);
});

test('synchronous throw from fetchPage rejects with the thrown object', async () => {
  const thrown = new Error('sync throw');
  const client = createClient([{ reply: page([row('a', 'A', '1')], 't1') }, { reply: { kind: 'throw', error: thrown } }]);
  await assert.rejects(syncFromLegacy(client), (error: unknown) => error === thrown);
  await settle();
  assert.deepEqual(client.tokens, ['', 't1']);
});

test('repeated non-empty token rejects without another request', async () => {
  const client = createClient([
    { reply: page([row('a', 'A', '1')], 't1') },
    { reply: page([row('b', 'B', '2')], 't2') },
    { reply: page([row('c', 'C', '3')], 't1') },
  ]);
  await assert.rejects(syncFromLegacy(client), (error: unknown) => error instanceof Error);
  await settle();
  assert.deepEqual(client.tokens, ['', 't1', 't2']);
});

test('synchronous callbacks are supported across pages', async () => {
  const client = createClient([
    { reply: page([row('a', 'A', '1')], 't1'), sync: true },
    { reply: page([row('b', 'B', '2')]), sync: true },
  ]);
  const result = await syncFromLegacy(client);
  assert.deepEqual(client.tokens, ['', 't1']);
  assert.deepEqual(result.map((entry) => entry.id), ['b', 'a']);
});

test('only the first callback per request counts', async () => {
  const client = createClient([
    { reply: page([row('a', 'A', '1')], 't1'), repeat: page([row('dup', 'Dup', '99')], 'other') },
    { reply: page([row('b', 'B', '2')]), sync: true, repeat: { kind: 'error', error: new Error('late') } },
  ]);
  const result = await syncFromLegacy(client);
  await settle();
  assert.deepEqual(client.tokens, ['', 't1']);
  assert.deepEqual(result.map((entry) => entry.id), ['b', 'a']);
});

test('a late success after an error does not resume paging', async () => {
  const failure = new Error('first wins');
  const client = createClient([
    { reply: { kind: 'error', error: failure }, repeat: page([row('a', 'A', '1')], 't1') },
  ]);
  await assert.rejects(syncFromLegacy(client), (error: unknown) => error === failure);
  await settle();
  assert.deepEqual(client.tokens, ['']);
});
