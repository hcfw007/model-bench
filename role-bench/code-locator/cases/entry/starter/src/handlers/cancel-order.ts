import type { Handler } from '../http/router.ts';
import { closeOrder, findOrder } from '../domain/order-store.ts';

/**
 * v1 customer cancellation. Kept for old app builds; new clients use the v2 API.
 * Mounted only when `enableLegacyApi` is on.
 */
export const cancelOrderLegacy: Handler = async (req) => {
  const order = findOrder(req.params.id ?? '');
  if (!order || order.ownerId !== req.userId) return { status: 404, body: null };
  if (order.state !== 'pending_payment') return { status: 409, body: { error: 'not_cancellable' } };
  return { status: 200, body: closeOrder(order.id, 'customer_cancel') };
};
