import assert from 'node:assert/strict';
import { test } from 'node:test';

import { OutboxDrainer } from './src/outbox.ts';
import { TargetGoneError, TargetUnavailableError } from './src/transport.ts';
import type { OutboxEntry, Transport } from './src/transport.ts';

type Step = 'ok' | 'gone' | 'offline' | Error;

interface ScriptedTransport extends Transport {
  readonly calls: string[];
  maxInFlight(): number;
}

class SubclassedUnavailableError extends TargetUnavailableError {}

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
      if (step === 'offline') throw new TargetUnavailableError(delivered.target);
      if (step instanceof Error) throw step;
    },
  };
}

function enqueueAll(drainer: OutboxDrainer, entries: readonly OutboxEntry[]): void {
  for (const queued of entries) assert.equal(drainer.enqueue(queued), true);
}

function reportOf(report: { delivered: readonly string[]; dead: readonly string[]; deferred: readonly string[] }) {
  return { delivered: [...report.delivered], dead: [...report.dead], deferred: [...report.deferred] };
}

test('reports an empty deferred list when nothing is offline', async () => {
  const drainer = new OutboxDrainer(createTransport({ b: ['gone'] }));
  assert.deepEqual(reportOf(await drainer.drain()), { delivered: [], dead: [], deferred: [] });
  enqueueAll(drainer, [entry('a'), entry('b')]);
  assert.deepEqual(reportOf(await drainer.drain()), { delivered: ['a'], dead: ['b'], deferred: [] });
});

test('offline entry stays in place and the drain continues', async () => {
  const transport = createTransport({ b: ['offline'] });
  const drainer = new OutboxDrainer(transport);
  enqueueAll(drainer, [entry('a'), entry('b'), entry('c')]);
  const report = await drainer.drain();
  assert.deepEqual(reportOf(report), { delivered: ['a', 'c'], dead: [], deferred: ['b'] });
  assert.deepEqual(drainer.pendingIds(), ['b']);
  assert.equal(drainer.isDelivered('b'), false);
  assert.deepEqual(drainer.deadIds(), []);
  assert.deepEqual(transport.calls, ['a', 'b', 'c']);
});

test('offline entry is retried after recovery and delivered exactly once', async () => {
  const transport = createTransport({ b: ['offline', 'offline'] });
  const drainer = new OutboxDrainer(transport);
  enqueueAll(drainer, [entry('a'), entry('b')]);
  await drainer.drain();
  const second = await drainer.drain();
  assert.deepEqual(reportOf(second), { delivered: [], dead: [], deferred: ['b'] });
  const third = await drainer.drain();
  assert.deepEqual(reportOf(third), { delivered: ['b'], dead: [], deferred: [] });
  assert.equal(drainer.isDelivered('b'), true);
  assert.equal(drainer.enqueue(entry('b')), false);
  const fourth = await drainer.drain();
  assert.deepEqual(reportOf(fourth), { delivered: [], dead: [], deferred: [] });
  assert.deepEqual(transport.calls.filter((id) => id === 'b'), ['b', 'b', 'b']);
});

test('subclasses of TargetUnavailableError are deferred too', async () => {
  const transport: Transport = {
    async deliver(delivered: OutboxEntry): Promise<void> {
      if (delivered.id === 'x') throw new SubclassedUnavailableError(delivered.target);
    },
  };
  const drainer = new OutboxDrainer(transport);
  enqueueAll(drainer, [entry('x'), entry('y')]);
  assert.deepEqual(reportOf(await drainer.drain()), { delivered: ['y'], dead: [], deferred: ['x'] });
  assert.deepEqual(drainer.pendingIds(), ['x']);
});

test('later entries of an offline target are skipped within the same drain only', async () => {
  const transport = createTransport({ a1: ['offline'] });
  const drainer = new OutboxDrainer(transport);
  enqueueAll(drainer, [entry('a1', 'A'), entry('b1', 'B'), entry('a2', 'A'), entry('b2', 'B'), entry('a3', 'A')]);
  const first = await drainer.drain();
  assert.deepEqual(reportOf(first), { delivered: ['b1', 'b2'], dead: [], deferred: ['a1', 'a2', 'a3'] });
  assert.deepEqual(transport.calls, ['a1', 'b1', 'b2']);
  assert.deepEqual(drainer.pendingIds(), ['a1', 'a2', 'a3']);

  const second = await drainer.drain();
  assert.deepEqual(reportOf(second), { delivered: ['a1', 'a2', 'a3'], dead: [], deferred: [] });
  assert.deepEqual(transport.calls, ['a1', 'b1', 'b2', 'a1', 'a2', 'a3']);
  assert.equal(transport.maxInFlight(), 1);
});

test('pending order is preserved around deferred and finished entries', async () => {
  const drainer = new OutboxDrainer(createTransport({ b: ['offline'], d: ['offline'] }));
  enqueueAll(drainer, [entry('a'), entry('b'), entry('c'), entry('d'), entry('e')]);
  await drainer.drain();
  assert.deepEqual(drainer.pendingIds(), ['b', 'd']);
  enqueueAll(drainer, [entry('f')]);
  assert.deepEqual(drainer.pendingIds(), ['b', 'd', 'f']);
});

test('a retried entry whose target is now gone is dead-lettered', async () => {
  const drainer = new OutboxDrainer(createTransport({ a: ['offline', 'gone'] }));
  enqueueAll(drainer, [entry('a'), entry('b')]);
  await drainer.drain();
  const report = await drainer.drain();
  assert.deepEqual(reportOf(report), { delivered: [], dead: ['a'], deferred: [] });
  assert.deepEqual(drainer.deadIds(), ['a']);
  assert.deepEqual(drainer.pendingIds(), []);
  assert.equal(drainer.enqueue(entry('a')), false);
});

test('a retried entry failing with another error rejects the drain and stays queued', async () => {
  const failure = new Error('boom on retry');
  const transport = createTransport({ a: ['offline', failure] });
  const drainer = new OutboxDrainer(transport);
  enqueueAll(drainer, [entry('a'), entry('b')]);
  await drainer.drain();
  enqueueAll(drainer, [entry('c')]);
  await assert.rejects(drainer.drain(), (error: unknown) => error === failure);
  assert.deepEqual(drainer.pendingIds(), ['a', 'c']);
  const report = await drainer.drain();
  assert.deepEqual(reportOf(report), { delivered: ['a', 'c'], dead: [], deferred: [] });
});

test('concurrent drain calls share one run and deliver each entry once', async () => {
  const transport = createTransport({ b: ['offline'], c: ['gone'] });
  const drainer = new OutboxDrainer(transport);
  enqueueAll(drainer, [entry('a'), entry('b'), entry('c'), entry('d')]);
  const first = drainer.drain();
  const second = drainer.drain();
  const [firstReport, secondReport] = await Promise.all([first, second]);
  const expected = { delivered: ['a', 'd'], dead: ['c'], deferred: ['b'] };
  assert.deepEqual(reportOf(firstReport), expected);
  assert.deepEqual(reportOf(secondReport), expected);
  assert.deepEqual(transport.calls, ['a', 'b', 'c', 'd']);
  assert.equal(transport.maxInFlight(), 1);

  const next = await drainer.drain();
  assert.deepEqual(reportOf(next), { delivered: ['b'], dead: [], deferred: [] });
  assert.deepEqual(transport.calls, ['a', 'b', 'c', 'd', 'b']);
});

test('a drain called mid-delivery joins the running one', async () => {
  let drainer!: OutboxDrainer;
  let joined: Promise<unknown> | undefined;
  const transport = createTransport({}, (delivered) => {
    if (delivered.id === 'b') joined = drainer.drain();
  });
  drainer = new OutboxDrainer(transport);
  enqueueAll(drainer, [entry('a'), entry('b'), entry('c')]);
  const report = await drainer.drain();
  assert.ok(joined !== undefined);
  const joinedReport = (await joined) as typeof report;
  assert.deepEqual(reportOf(joinedReport), reportOf(report));
  assert.deepEqual(transport.calls, ['a', 'b', 'c']);
});

test('concurrent callers share the same rejection and a later drain starts fresh', async () => {
  const failure = new Error('shared failure');
  const transport = createTransport({ b: [failure] });
  const drainer = new OutboxDrainer(transport);
  enqueueAll(drainer, [entry('a'), entry('b')]);
  const first = drainer.drain();
  const second = drainer.drain();
  await assert.rejects(first, (error: unknown) => error === failure);
  await assert.rejects(second, (error: unknown) => error === failure);
  assert.deepEqual(transport.calls, ['a', 'b']);

  const report = await drainer.drain();
  assert.deepEqual(reportOf(report), { delivered: ['b'], dead: [], deferred: [] });
  assert.deepEqual(transport.calls, ['a', 'b', 'b']);
});

test('enqueue rejects ids that are in flight, delivered or awaiting retry', async () => {
  let drainer!: OutboxDrainer;
  const inFlightResults: boolean[] = [];
  const transport = createTransport({ b: ['offline'] }, (delivered) => {
    inFlightResults.push(drainer.enqueue(entry(delivered.id)));
  });
  drainer = new OutboxDrainer(transport);
  enqueueAll(drainer, [entry('a'), entry('b')]);
  await drainer.drain();
  assert.deepEqual(inFlightResults, [false, false]);
  assert.equal(drainer.enqueue(entry('a')), false);
  assert.equal(drainer.enqueue(entry('b')), false);
  assert.deepEqual(drainer.pendingIds(), ['b']);
  await drainer.drain();
  assert.deepEqual(transport.calls, ['a', 'b', 'b']);
  assert.equal(drainer.enqueue(entry('b')), false);
});
