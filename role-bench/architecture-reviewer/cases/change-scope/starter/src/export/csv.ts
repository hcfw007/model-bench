import type { Order } from '../domain/status.ts';

const EXPORTABLE = new Set<string>(['pending', 'paid', 'shipped']);

export function toCsv(orders: readonly Order[]): string {
  const lines = orders
    .filter((order) => EXPORTABLE.has(order.status))
    .map((order) => `${order.id},${order.status},${order.amountMinor}`);
  return ['id,status,amountMinor', ...lines].join('\n');
}
