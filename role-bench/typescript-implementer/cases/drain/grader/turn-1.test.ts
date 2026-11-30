import assert from 'node:assert/strict';
import { test } from 'node:test';

import { OutboxDrainer } from './src/outbox.ts';
import { TargetGoneError } from './src/transport.ts';
import type { OutboxEntry, Transport } from './src/transport.ts';

type Step = 'ok' | 'gone' | Error;

interface ScriptedTransport extends Transport {
  readonly calls: string[];
  maxInFlight(): number;
}

class SubclassedGoneError extends TargetGoneError {}

function entry(id: string, target = `t-${id}`): OutboxEntry {
  return { id, target, payload: `payload-${id}` };
}

/** Steps are consumed per id on each deliver call; missing steps succeed. */
function createTransport(
  script: Readonly<Record<string, readonly Step[]>> = {},
  onDeliver?: (entry: OutboxEntry) => void,
): ScriptedTransport {
  const calls: string[] = [];
  const attempts = new Map<string, number>();
  let inFlight = 0;
  let peak = 0;
  return {
    calls,
    maxInFlight: () => peak,
    async deliver(delivered: OutboxEntry): Promise<void> {
      calls.push(delivered.id);
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      const attempt = attempts.get(delivered.id) ?? 0;
      attempts.set(delivered.id, attempt + 1);
      onDeliver?.(delivered);
      await new Promise<void>((resolve) => setImmediate(resolve));
      inFlight -= 1;
      const step = script[delivered.id]?.[attempt] ?? 'ok';
      if (step === 'gone') throw new TargetGoneError(delivered.target);
      if (step instanceof Error) throw step;
    },
  };
}

function enqueueAll(drainer: OutboxDrainer, ids: readonly string[]): void {
  for (const id of ids) assert.equal(drainer.enqueue(entry(id)), true);
}

test('delivers everything in order, one at a time', async () => {
  const transport = createTransport();
  const drainer = new OutboxDrainer(transport);
  enqueueAll(drainer, ['a', 'b', 'c']);
  const report = await drainer.drain();
  assert.deepEqual(report.delivered, ['a', 'b', 'c']);
  assert.deepEqual(report.dead, []);
  assert.deepEqual(transport.calls, ['a', 'b', 'c']);
  assert.equal(transport.maxInFlight(), 1);
  assert.deepEqual(drainer.pendingIds(), []);
  assert.equal(drainer.isDelivered('b'), true);
});

test('gone target is dead-lettered and does not block later entries', async () => {
  const transport = createTransport({ b: ['gone'] });
  const drainer = new OutboxDrainer(transport);
  enqueueAll(drainer, ['a', 'b', 'c']);
  const report = await drainer.drain();
  assert.deepEqual(report.delivered, ['a', 'c']);
  assert.deepEqual(report.dead, ['b']);
  assert.deepEqual(drainer.deadIds(), ['b']);
  assert.deepEqual(drainer.pendingIds(), []);
  assert.equal(drainer.isDelivered('b'), false);
  assert.equal(drainer.isDelivered('c'), true);
});

test('subclasses of TargetGoneError are dead-lettered too', async () => {
  const transport: Transport = {
    async deliver(delivered: OutboxEntry): Promise<void> {
      if (delivered.id === 'x') throw new SubclassedGoneError(delivered.target);
    },
  };
  const drainer = new OutboxDrainer(transport);
  enqueueAll(drainer, ['x', 'y']);
  const report = await drainer.drain();
  assert.deepEqual(report.delivered, ['y']);
  assert.deepEqual(report.dead, ['x']);
});

test('dead entries are never retried and cannot be re-enqueued', async () => {
  const transport = createTransport({ a: ['gone'] });
  const drainer = new OutboxDrainer(transport);
  enqueueAll(drainer, ['a']);
  await drainer.drain();
  assert.equal(drainer.enqueue(entry('a')), false);
  const second = await drainer.drain();
  assert.deepEqual(second.delivered, []);
  assert.deepEqual(second.dead, []);
  assert.deepEqual(transport.calls, ['a']);
  assert.deepEqual(drainer.deadIds(), ['a']);
});

test('dead ids accumulate in dead-letter order across drains', async () => {
  const transport = createTransport({ a: ['gone'], c: ['gone'] });
  const drainer = new OutboxDrainer(transport);
  enqueueAll(drainer, ['a', 'b']);
  await drainer.drain();
  enqueueAll(drainer, ['c']);
  const report = await drainer.drain();
  assert.deepEqual(report.dead, ['c']);
  assert.deepEqual(drainer.deadIds(), ['a', 'c']);
});

test('other errors reject with the same value and keep the remaining queue', async () => {
  const failure = new Error('transport exploded');
  const transport = createTransport({ c: [failure], a: ['gone'] });
  const drainer = new OutboxDrainer(transport);
  enqueueAll(drainer, ['a', 'b', 'c', 'd']);
  await assert.rejects(drainer.drain(), (error: unknown) => error === failure);
  assert.deepEqual(transport.calls, ['a', 'b', 'c']);
  assert.deepEqual(drainer.pendingIds(), ['c', 'd']);
  assert.deepEqual(drainer.deadIds(), ['a']);
  assert.equal(drainer.isDelivered('b'), true);
  assert.equal(drainer.isDelivered('c'), false);

  const report = await drainer.drain();
  assert.deepEqual(report.delivered, ['c', 'd']);
  assert.deepEqual(report.dead, []);
  assert.deepEqual(transport.calls, ['a', 'b', 'c', 'c', 'd']);
  assert.deepEqual(drainer.pendingIds(), []);
});

test('non-Error rejection values are propagated as is', async () => {
  const reason = { code: 'weird' };
  const transport: Transport = {
    deliver: () => Promise.reject(reason),
  };
  const drainer = new OutboxDrainer(transport);
  enqueueAll(drainer, ['a']);
  await assert.rejects(drainer.drain(), (error: unknown) => error === reason);
  assert.deepEqual(drainer.pendingIds(), ['a']);
});

test('entries enqueued during a drain wait for the next drain', async () => {
  let drainer!: OutboxDrainer;
  const transport = createTransport({}, (delivered) => {
    if (delivered.id === 'a') assert.equal(drainer.enqueue(entry('late')), true);
  });
  drainer = new OutboxDrainer(transport);
  enqueueAll(drainer, ['a', 'b']);
  const report = await drainer.drain();
  assert.deepEqual(report.delivered, ['a', 'b']);
  assert.deepEqual(drainer.pendingIds(), ['late']);
  const next = await drainer.drain();
  assert.deepEqual(next.delivered, ['late']);
});

test('empty drain reports nothing', async () => {
  const drainer = new OutboxDrainer(createTransport());
  const report = await drainer.drain();
  assert.deepEqual(report.delivered, []);
  assert.deepEqual(report.dead, []);
});

test('enqueue validates and deduplicates', async () => {
  const drainer = new OutboxDrainer(createTransport());
  assert.throws(() => drainer.enqueue(entry('')), RangeError);
  assert.equal(drainer.enqueue(entry('a')), true);
  assert.equal(drainer.enqueue(entry('a')), false);
  assert.deepEqual(drainer.pendingIds(), ['a']);
  await drainer.drain();
  assert.equal(drainer.enqueue(entry('a')), false);
  assert.deepEqual(drainer.pendingIds(), []);
});

test('query methods return fresh arrays', async () => {
  const drainer = new OutboxDrainer(createTransport({ b: ['gone'] }));
  enqueueAll(drainer, ['a', 'b', 'c']);
  const pending = drainer.pendingIds();
  pending.push('injected');
  assert.deepEqual(drainer.pendingIds(), ['a', 'b', 'c']);
  await drainer.drain();
  const dead = drainer.deadIds();
  dead.push('injected');
  assert.deepEqual(drainer.deadIds(), ['b']);
});
