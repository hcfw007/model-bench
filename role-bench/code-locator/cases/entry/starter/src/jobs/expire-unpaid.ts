import { closeOrder, listOrders } from '../domain/order-store.ts';

const UNPAID_TTL_MS = 24 * 60 * 60_000;

/** Nightly job: auto-cancels orders left unpaid for a day. Runs from the scheduler, not over HTTP. */
export function expireUnpaidOrders(now: number = Date.now()): number {
  let closedCount = 0;
  for (const order of listOrders()) {
    if (order.state === 'pending_payment' && now - order.createdAt > UNPAID_TTL_MS) {
      closeOrder(order.id, 'auto_cancel_unpaid');
      closedCount += 1;
    }
  }
  return closedCount;
}
