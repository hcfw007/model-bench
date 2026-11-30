import type { Order } from '../domain/status.ts';

export function shouldNotifyBuyer(order: Order): boolean {
  return order.status === 'shipped';
}
