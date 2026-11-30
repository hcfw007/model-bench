import assert from 'node:assert/strict';
import { test } from 'node:test';

import { EventBus } from '../src/events/bus.ts';
import { ORDER_PAID } from '../src/events/names.ts';
import { markPaid } from '../src/checkout/pay.ts';

test('markPaid emits order.paid', () => {
  const bus = new EventBus();
  const seen: string[] = [];
  bus.on(ORDER_PAID, (event) => seen.push(event.orderId));
  markPaid(bus, 'o-1');
  assert.deepEqual(seen, ['o-1']);
});
