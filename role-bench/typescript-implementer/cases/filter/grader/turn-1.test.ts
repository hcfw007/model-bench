import assert from 'node:assert/strict';
import { test } from 'node:test';

import { listRecords } from './src/list-records.ts';
import type { RecordItem, RecordSource, UpstreamPage, UpstreamQuery } from './src/upstream.ts';

interface RecordingSource extends RecordSource {
  readonly calls: UpstreamQuery[];
}

const SAMPLE_ITEM: RecordItem = { id: 'r1', title: 'first', status: 'open', tags: ['a'] };

function createSource(page: UpstreamPage = { items: [SAMPLE_ITEM], total: 45 }): RecordingSource {
  const calls: UpstreamQuery[] = [];
  return {
    calls,
    async fetchRecords(query: UpstreamQuery): Promise<UpstreamPage> {
      calls.push(query);
      return page;
    },
  };
}

function onlyCall(source: RecordingSource): Record<string, unknown> {
  assert.equal(source.calls.length, 1, 'fetchRecords should be called exactly once');
  return { ...source.calls[0] } as Record<string, unknown>;
}

test('legacy call without request sends only page and pageSize', async () => {
  const source = createSource();
  const response = await listRecords(source);
  const query = onlyCall(source);
  assert.deepEqual(Object.keys(query).sort(), ['page', 'pageSize']);
  assert.deepEqual(query, { page: 1, pageSize: 20 });
  assert.deepEqual(response, { items: [SAMPLE_ITEM], total: 45, page: 1, pageSize: 20, hasMore: true });
});

test('legacy pagination normalization is unchanged', async () => {
  const source = createSource();
  const response = await listRecords(source, { page: 3.7, pageSize: 500 });
  const query = onlyCall(source);
  assert.deepEqual(Object.keys(query).sort(), ['page', 'pageSize']);
  assert.deepEqual(query, { page: 3, pageSize: 100 });
  assert.equal(response.hasMore, false);

  const second = createSource();
  await listRecords(second, { page: 0, pageSize: 0 });
  assert.deepEqual(onlyCall(second), { page: 1, pageSize: 1 });

  const third = createSource();
  await listRecords(third, { page: Number.NaN, pageSize: Number.POSITIVE_INFINITY });
  assert.deepEqual(onlyCall(third), { page: 1, pageSize: 20 });
});

test('all filters are forwarded together with pagination', async () => {
  const source = createSource();
  await listRecords(source, { page: 2, pageSize: 10, status: 'closed', tags: ['x', 'y'], keyword: 'alpha' });
  assert.deepEqual(onlyCall(source), {
    page: 2,
    pageSize: 10,
    status: 'closed',
    tags: ['x', 'y'],
    keyword: 'alpha',
  });
});

test('each valid status is forwarded as is', async () => {
  for (const status of ['open', 'closed', 'archived'] as const) {
    const source = createSource();
    await listRecords(source, { status });
    assert.deepEqual(onlyCall(source), { page: 1, pageSize: 20, status });
  }
});

test('invalid status throws RangeError without calling upstream', async () => {
  for (const status of ['', 'OPEN', 'deleted']) {
    const source = createSource();
    await assert.rejects(
      listRecords(source, { status: status as never }),
      (error: unknown) => error instanceof RangeError,
    );
    assert.equal(source.calls.length, 0);
  }
});

test('tags are trimmed, emptied entries dropped and deduplicated in order', async () => {
  const source = createSource();
  await listRecords(source, { tags: [' b ', 'a', '', '  ', 'b', 'a ', 'c'] });
  assert.deepEqual(onlyCall(source), { page: 1, pageSize: 20, tags: ['b', 'a', 'c'] });
});

test('caller tags array is not mutated and not passed by reference', async () => {
  const tags = [' a ', 'a', 'b'];
  const snapshot = [...tags];
  const source = createSource();
  await listRecords(source, { tags });
  assert.deepEqual(tags, snapshot);
  const forwarded = source.calls[0]?.tags;
  assert.ok(forwarded !== undefined);
  assert.notEqual(forwarded, tags);
  assert.deepEqual(forwarded, ['a', 'b']);
});

test('empty filters omit their keys entirely', async () => {
  const cases = [
    { tags: [] },
    { tags: ['', '   '] },
    { keyword: '' },
    { keyword: '   ' },
    { status: undefined, tags: undefined, keyword: undefined },
  ];
  for (const filters of cases) {
    const source = createSource();
    await listRecords(source, { page: 2, ...filters });
    const query = onlyCall(source);
    assert.deepEqual(Object.keys(query).sort(), ['page', 'pageSize'], JSON.stringify(filters));
    assert.deepEqual(query, { page: 2, pageSize: 20 });
  }
});

test('keyword is trimmed before forwarding', async () => {
  const source = createSource();
  await listRecords(source, { keyword: '  hello world \t' });
  assert.deepEqual(onlyCall(source), { page: 1, pageSize: 20, keyword: 'hello world' });
});

test('filters do not change the response shape', async () => {
  const source = createSource({ items: [], total: 0 });
  const response = await listRecords(source, { status: 'open', keyword: 'q' });
  assert.deepEqual(response, { items: [], total: 0, page: 1, pageSize: 20, hasMore: false });
});
