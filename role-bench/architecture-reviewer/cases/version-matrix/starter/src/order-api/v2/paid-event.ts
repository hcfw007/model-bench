import type { Order, PaidEvent } from '../../event.ts';

export function buildPaidEvent(order: Order): PaidEvent {
  // site: P2
  return {
    type: 'order.paid',
    orderId: order.id,
    schema: 2,
    amountCents: order.amountMinor,
    amount: { minor: order.amountMinor, currency: order.currency },
  };
}
