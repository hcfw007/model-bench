import type { Handler } from '../http/router.ts';
import { closeOrder, findOrder } from '../domain/order-store.ts';

/** Draft for the v3 API with partial-cancel support. Not released yet. */
export const cancelOrder: Handler = async (req) => {
  const order = findOrder(req.params.id ?? '');
  if (!order || order.ownerId !== req.userId) return { status: 404, body: null };
  return { status: 202, body: closeOrder(order.id, 'customer_cancel_v3') };
};
