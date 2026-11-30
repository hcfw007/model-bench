import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Ledger, LedgerEntry } from './src/ledger.ts';
import { SettlementService } from './src/settlement.ts';
import type { PaymentCallback } from './src/settlement.ts';

interface PendingCredit {
  readonly entry: LedgerEntry;
  resolve(): void;
}

interface ControlledLedger extends Ledger {
  readonly pending: PendingCredit[];
}

function createControlledLedger(): ControlledLedger {
  const pending: PendingCredit[] = [];
  return {
    pending,
    credit(entry: LedgerEntry): Promise<void> {
      return new Promise<void>((resolve) => {
        pending.push({ entry, resolve });
      });
    },
  };
}

function createImmediateLedger(): Ledger & { readonly entries: LedgerEntry[] } {
  const entries: LedgerEntry[] = [];
  return {
    entries,
    async credit(entry: LedgerEntry): Promise<void> {
      entries.push(entry);
    },
  };
}

async function flushMicrotasks(): Promise<void> {
  for (let round = 0; round < 50; round += 1) {
    await Promise.resolve();
  }
}

type Outcome = { readonly kind: 'pending' } | { readonly kind: 'done'; readonly value: unknown };

function track(promise: Promise<unknown>): () => Outcome {
  let current: Outcome = { kind: 'pending' };
  void promise.then((value) => {
    current = { kind: 'done', value };
  });
  return () => current;
}

const CALLBACK: PaymentCallback = { paymentId: 'pay-1', orderId: 'order-1', amountCents: 1250 };

test('single callback credits once and reports settled', async () => {
  const ledger = createImmediateLedger();
  const service = new SettlementService(ledger);
  assert.deepEqual(await service.handleCallback(CALLBACK), { status: 'settled' });
  assert.deepEqual(ledger.entries, [{ orderId: 'order-1', amountCents: 1250, reference: 'pay-1' }]);
  assert.equal(service.isSettled('pay-1'), true);
});

test('sequential duplicate returns duplicate without crediting again', async () => {
  const ledger = createImmediateLedger();
  const service = new SettlementService(ledger);
  await service.handleCallback(CALLBACK);
  assert.deepEqual(await service.handleCallback({ ...CALLBACK }), { status: 'duplicate' });
  assert.equal(ledger.entries.length, 1);
});

test('concurrent duplicates credit exactly once', async () => {
  const ledger = createImmediateLedger();
  const service = new SettlementService(ledger);
  const results = await Promise.all(
    Array.from({ length: 5 }, () => service.handleCallback({ ...CALLBACK })),
  );
  assert.equal(ledger.entries.length, 1);
  assert.deepEqual(
    results.map((result) => result.status).sort(),
    ['duplicate', 'duplicate', 'duplicate', 'duplicate', 'settled'],
  );
});

test('first concurrent call is the settled one', async () => {
  const ledger = createImmediateLedger();
  const service = new SettlementService(ledger);
  const [first, second] = await Promise.all([
    service.handleCallback(CALLBACK),
    service.handleCallback(CALLBACK),
  ]);
  assert.deepEqual(first, { status: 'settled' });
  assert.deepEqual(second, { status: 'duplicate' });
});

test('concurrent duplicate waits until the in-flight credit completes', async () => {
  const ledger = createControlledLedger();
  const service = new SettlementService(ledger);
  const first = track(service.handleCallback(CALLBACK));
  await flushMicrotasks();
  const second = track(service.handleCallback(CALLBACK));
  await flushMicrotasks();

  assert.equal(ledger.pending.length, 1, 'duplicate must not start a second credit');
  assert.equal(first().kind, 'pending');
  assert.equal(second().kind, 'pending', 'duplicate must not resolve before the credit completes');
  assert.equal(service.isSettled('pay-1'), false, 'not settled while credit is in flight');

  ledger.pending[0]?.resolve();
  await flushMicrotasks();

  assert.deepEqual(first(), { kind: 'done', value: { status: 'settled' } });
  assert.deepEqual(second(), { kind: 'done', value: { status: 'duplicate' } });
  assert.equal(service.isSettled('pay-1'), true);
  assert.equal(ledger.pending.length, 1);
});

test('different payment ids proceed concurrently and independently', async () => {
  const ledger = createControlledLedger();
  const service = new SettlementService(ledger);
  const first = track(service.handleCallback(CALLBACK));
  const second = track(service.handleCallback({ paymentId: 'pay-2', orderId: 'order-2', amountCents: 99 }));
  await flushMicrotasks();

  assert.equal(ledger.pending.length, 2, 'unrelated payments must not be serialized');
  ledger.pending[1]?.resolve();
  await flushMicrotasks();
  assert.deepEqual(second(), { kind: 'done', value: { status: 'settled' } });
  assert.equal(first().kind, 'pending');

  ledger.pending[0]?.resolve();
  await flushMicrotasks();
  assert.deepEqual(first(), { kind: 'done', value: { status: 'settled' } });
});

test('invalid callbacks are still rejected with RangeError and never credit', async () => {
  const ledger = createImmediateLedger();
  const service = new SettlementService(ledger);
  const invalid: PaymentCallback[] = [
    { paymentId: '', orderId: 'order-1', amountCents: 1 },
    { paymentId: 'pay-x', orderId: 'order-1', amountCents: 0 },
    { paymentId: 'pay-y', orderId: 'order-1', amountCents: 1.5 },
  ];
  for (const callback of invalid) {
    await assert.rejects(service.handleCallback(callback), RangeError);
  }
  assert.equal(ledger.entries.length, 0);
});
