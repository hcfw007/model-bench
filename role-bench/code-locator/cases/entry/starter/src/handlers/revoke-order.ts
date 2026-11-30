import type { Handler } from '../http/router.ts';
import { closeOrder, findOrder } from '../domain/order-store.ts';
import { loadConfig } from '../config/load-config.ts';

const MINUTE_MS = 60_000;

/** Customer-initiated revoke ("取消订单" in the app). Allowed within the revoke window or before payment. */
export const revokeOrder: Handler = async (req) => {
  const order = findOrder(req.params.id ?? '');
  if (!order || order.ownerId !== req.userId) return { status: 404, body: null };
  const windowMs = loadConfig().revokeTimeoutMinutes * MINUTE_MS;
  const withinWindow = Date.now() - order.createdAt <= windowMs;
  if (order.state === 'pending_payment' || (order.state === 'paid' && withinWindow)) {
    return { status: 200, body: closeOrder(order.id, 'customer_revoke') };
  }
  return { status: 409, body: { error: 'revoke_window_passed' } };
};
