import type { OrderStatus } from '../domain/status.ts';

const STATUS_LABELS: Record<OrderStatus, string> = {
  pending: '待支付',
  paid: '已支付',
  shipped: '已发货',
};

export function statusLabel(status: OrderStatus): string {
  return STATUS_LABELS[status];
}
