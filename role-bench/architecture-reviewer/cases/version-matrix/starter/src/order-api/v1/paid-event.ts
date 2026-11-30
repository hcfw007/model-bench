import { UnsupportedCurrencyError } from '../../event.ts';
import type { Order, PaidEvent } from '../../event.ts';

export function buildPaidEvent(order: Order): PaidEvent {
  // site: P1
  if (order.currency !== 'CNY') {
    throw new UnsupportedCurrencyError(`order-api v1 cannot publish ${order.currency} orders`);
  }
  return { type: 'order.paid', orderId: order.id, amountCents: order.amountMinor };
}
