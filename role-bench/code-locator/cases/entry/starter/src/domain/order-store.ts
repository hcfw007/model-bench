export type OrderState = 'pending_payment' | 'paid' | 'shipped' | 'closed';

export interface Order {
  readonly id: string;
  readonly ownerId: string;
  readonly state: OrderState;
  readonly createdAt: number;
  readonly closedReason?: string;
}

const orders = new Map<string, Order>();

export function findOrder(id: string): Order | undefined {
  return orders.get(id);
}

export function listOrders(): readonly Order[] {
  return [...orders.values()];
}

export function closeOrder(id: string, reason: string): Order | undefined {
  const order = orders.get(id);
  if (!order) return undefined;
  const closed: Order = { ...order, state: 'closed', closedReason: reason };
  orders.set(id, closed);
  return closed;
}
