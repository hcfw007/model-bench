import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { Ledger, LedgerEntry } from './src/ledger.ts';
import { SettlementService } from './src/settlement.ts';
import type { PaymentCallback } from './src/settlement.ts';

interface PendingCredit {
  readonly entry: LedgerEntry;
  resolve(): void;
  reject(error: Error): void;
}

interface ControlledLedger extends Ledger {
  readonly pending: PendingCredit[];
}

function createControlledLedger(): ControlledLedger {
  const pending: PendingCredit[] = [];
  return {
    pending,
    credit(entry: LedgerEntry): Promise<void> {
      return new Promise<void>((resolve, reject) => {
        pending.push({ entry, resolve, reject });
      });
    },
  };
}

interface ScriptedLedger extends Ledger {
  readonly attempts: LedgerEntry[];
  readonly errors: Error[];
}

/** Fails the first `failures` credit calls, then succeeds. */
function createFlakyLedger(failures: number): ScriptedLedger {
  const attempts: LedgerEntry[] = [];
  const errors: Error[] = [];
  return {
    attempts,
    errors,
    async credit(entry: LedgerEntry): Promise<void> {
      attempts.push(entry);
      if (attempts.length <= failures) {
        const error = new Error(`credit failed #${attempts.length}`);
        errors.push(error);
        throw error;
      }
    },
  };
}

async function flushMicrotasks(): Promise<void> {
  for (let round = 0; round < 50; round += 1) {
    await Promise.resolve();
  }
}

type Outcome =
  | { readonly kind: 'pending' }
  | { readonly kind: 'fulfilled'; readonly value: unknown }
  | { readonly kind: 'rejected'; readonly error: unknown };

function track(promise: Promise<unknown>): () => Outcome {
  let current: Outcome = { kind: 'pending' };
  promise.then(
    (value) => {
      current = { kind: 'fulfilled', value };
    },
    (error: unknown) => {
      current = { kind: 'rejected', error };
    },
  );
  return () => current;
}

const CALLBACK: PaymentCallback = { paymentId: 'pay-1', orderId: 'order-1', amountCents: 1250 };
const EXPECTED_ENTRY: LedgerEntry = { orderId: 'order-1', amountCents: 1250, reference: 'pay-1' };

test('transient failures are retried with the same entry until success', async () => {
  const ledger = createFlakyLedger(2);
  const service = new SettlementService(ledger);
  assert.deepEqual(await service.handleCallback(CALLBACK), { status: 'settled' });
  assert.deepEqual(ledger.attempts, [EXPECTED_ENTRY, EXPECTED_ENTRY, EXPECTED_ENTRY]);
  assert.equal(service.isSettled('pay-1'), true);
});

test('default maxAttempts is 3 and exhaustion rejects with the last error', async () => {
  const ledger = createFlakyLedger(3);
  const service = new SettlementService(ledger);
  await assert.rejects(service.handleCallback(CALLBACK), (error: unknown) => error === ledger.errors[2]);
  assert.equal(ledger.attempts.length, 3);
  assert.equal(service.isSettled('pay-1'), false);
});

test('maxAttempts option controls the total number of credit attempts', async () => {
  const once = createFlakyLedger(1);
  const singleAttempt = new SettlementService(once, { maxAttempts: 1 });
  await assert.rejects(singleAttempt.handleCallback(CALLBACK), (error: unknown) => error === once.errors[0]);
  assert.equal(once.attempts.length, 1);

  const flaky = createFlakyLedger(4);
  const fiveAttempts = new SettlementService(flaky, { maxAttempts: 5 });
  assert.deepEqual(await fiveAttempts.handleCallback(CALLBACK), { status: 'settled' });
  assert.equal(flaky.attempts.length, 5);
});

test('invalid maxAttempts throws RangeError at construction', () => {
  for (const maxAttempts of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => new SettlementService(createFlakyLedger(0), { maxAttempts }), RangeError, String(maxAttempts));
  }
});

test('empty options object keeps the default of 3 attempts', async () => {
  const ledger = createFlakyLedger(2);
  const service = new SettlementService(ledger, {});
  assert.deepEqual(await service.handleCallback(CALLBACK), { status: 'settled' });
  assert.equal(ledger.attempts.length, 3);
});

test('a later callback after exhaustion starts a fresh round and can settle', async () => {
  const ledger = createFlakyLedger(3);
  const service = new SettlementService(ledger);
  await assert.rejects(service.handleCallback(CALLBACK));
  assert.deepEqual(await service.handleCallback(CALLBACK), { status: 'settled' });
  assert.equal(ledger.attempts.length, 4);
  assert.deepEqual(await service.handleCallback(CALLBACK), { status: 'duplicate' });
  assert.equal(ledger.attempts.length, 4);
});

test('concurrent duplicates do not start credits during retries and share the success', async () => {
  const ledger = createControlledLedger();
  const service = new SettlementService(ledger);
  const first = track(service.handleCallback(CALLBACK));
  await flushMicrotasks();
  const second = track(service.handleCallback(CALLBACK));
  await flushMicrotasks();
  assert.equal(ledger.pending.length, 1);

  ledger.pending[0]?.reject(new Error('transient'));
  await flushMicrotasks();
  assert.equal(ledger.pending.length, 2, 'retry is issued once, not once per waiter');
  const third = track(service.handleCallback(CALLBACK));
  await flushMicrotasks();
  assert.equal(ledger.pending.length, 2, 'duplicate arriving mid-retry must not credit');
  assert.equal(first().kind, 'pending');
  assert.equal(second().kind, 'pending');
  assert.equal(third().kind, 'pending');
  assert.equal(service.isSettled('pay-1'), false);

  ledger.pending[1]?.resolve();
  await flushMicrotasks();
  assert.deepEqual(first(), { kind: 'fulfilled', value: { status: 'settled' } });
  assert.deepEqual(second(), { kind: 'fulfilled', value: { status: 'duplicate' } });
  assert.deepEqual(third(), { kind: 'fulfilled', value: { status: 'duplicate' } });
  assert.equal(ledger.pending.length, 2);
  assert.equal(service.isSettled('pay-1'), true);
});

test('concurrent duplicates reject with the same final error when attempts are exhausted', async () => {
  const ledger = createControlledLedger();
  const service = new SettlementService(ledger, { maxAttempts: 2 });
  const first = track(service.handleCallback(CALLBACK));
  const second = track(service.handleCallback(CALLBACK));
  await flushMicrotasks();
  assert.equal(ledger.pending.length, 1);

  ledger.pending[0]?.reject(new Error('first failure'));
  await flushMicrotasks();
  assert.equal(ledger.pending.length, 2);
  const finalError = new Error('final failure');
  ledger.pending[1]?.reject(finalError);
  await flushMicrotasks();

  for (const outcome of [first(), second()]) {
    assert.equal(outcome.kind, 'rejected');
    assert.equal(outcome.kind === 'rejected' ? outcome.error : undefined, finalError);
  }
  assert.equal(ledger.pending.length, 2);
  assert.equal(service.isSettled('pay-1'), false);

  const retry = track(service.handleCallback(CALLBACK));
  await flushMicrotasks();
  assert.equal(ledger.pending.length, 3, 'a new callback after failure starts a fresh credit');
  ledger.pending[2]?.resolve();
  await flushMicrotasks();
  assert.deepEqual(retry(), { kind: 'fulfilled', value: { status: 'settled' } });
});

test('a failing payment does not block or affect other payments', async () => {
  const ledger = createControlledLedger();
  const service = new SettlementService(ledger, { maxAttempts: 1 });
  const failing = track(service.handleCallback(CALLBACK));
  const other = track(service.handleCallback({ paymentId: 'pay-2', orderId: 'order-2', amountCents: 7 }));
  await flushMicrotasks();
  assert.equal(ledger.pending.length, 2);

  ledger.pending[0]?.reject(new Error('down'));
  ledger.pending[1]?.resolve();
  await flushMicrotasks();
  assert.equal(failing().kind, 'rejected');
  assert.deepEqual(other(), { kind: 'fulfilled', value: { status: 'settled' } });
  assert.equal(service.isSettled('pay-1'), false);
  assert.equal(service.isSettled('pay-2'), true);
});

test('validation still runs before any credit attempt', async () => {
  const ledger = createFlakyLedger(0);
  const service = new SettlementService(ledger);
  await assert.rejects(service.handleCallback({ ...CALLBACK, amountCents: -5 }), RangeError);
  await assert.rejects(service.handleCallback({ ...CALLBACK, paymentId: '' }), RangeError);
  assert.equal(ledger.attempts.length, 0);
});
