import type { Order, PaidEvent } from '../../event.ts';

/** v3 stops writing the legacy amountCents key; amount carries the same information. */
export function buildPaidEvent(order: Order): PaidEvent {
  // site: P3
  return {
    type: 'order.paid',
    orderId: order.id,
    schema: 3,
    amount: { minor: order.amountMinor, currency: order.currency },
  };
}
