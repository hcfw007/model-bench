export const ORDER_STATUSES = ['pending', 'paid', 'shipped'] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

export function isOrderStatus(value: string): value is OrderStatus {
  return (ORDER_STATUSES as readonly string[]).includes(value);
}

export interface Order {
  readonly id: string;
  readonly status: OrderStatus;
  readonly amountMinor: number;
}
