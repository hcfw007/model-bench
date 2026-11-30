import { ORDER_STATUSES } from '../domain/status.ts';
import type { Order, OrderStatus } from '../domain/status.ts';

/** Persisted row. statusCode values are already stored for existing orders and are never rewritten. */
export interface OrderRow {
  readonly id: string;
  readonly statusCode: number;
  readonly amountMinor: number;
}

export function toRow(order: Order): OrderRow {
  return { id: order.id, statusCode: ORDER_STATUSES.indexOf(order.status), amountMinor: order.amountMinor };
}

export function fromRow(row: OrderRow): Order {
  const status: OrderStatus | undefined = ORDER_STATUSES[row.statusCode];
  if (status === undefined) throw new RangeError(`unknown status code ${row.statusCode}`);
  return { id: row.id, status, amountMinor: row.amountMinor };
}
