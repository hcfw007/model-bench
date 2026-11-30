import type { Order, OrderStatus } from '../domain/status.ts';

export type StatusTotals = Record<OrderStatus, number>;

export function summarize(orders: readonly Order[]): StatusTotals {
  const totals: Record<OrderStatus, number> = { pending: 0, paid: 0, shipped: 0 };
  for (const order of orders) {
    totals[bucketOf(order.status)] += order.amountMinor;
  }
  return totals;
}

function bucketOf(status: OrderStatus): OrderStatus {
  switch (status) {
    case 'pending':
    case 'paid':
    case 'shipped':
      return status;
    default:
      return assertNever(status);
  }
}

function assertNever(value: never): never {
  throw new Error(`unhandled status ${String(value)}`);
}
