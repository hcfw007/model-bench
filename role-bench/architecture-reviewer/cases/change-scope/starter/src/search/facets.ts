import { ORDER_STATUSES } from '../domain/status.ts';
import type { Order, OrderStatus } from '../domain/status.ts';

export interface Facet {
  readonly status: OrderStatus;
  readonly count: number;
}

export function statusFacets(orders: readonly Order[]): Facet[] {
  return ORDER_STATUSES.map((status) => ({
    status,
    count: orders.filter((order) => order.status === status).length,
  }));
}
