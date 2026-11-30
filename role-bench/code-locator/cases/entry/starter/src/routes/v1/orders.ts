import { Router } from '../../http/router.ts';
import { cancelOrderLegacy } from '../../handlers/cancel-order.ts';
import { findOrder } from '../../domain/order-store.ts';

export function ordersV1Router(): Router {
  return new Router()
    .get('/orders/:id', async (req) => ({ status: 200, body: findOrder(req.params.id ?? '') ?? null }))
    .post('/orders/:id/cancel', cancelOrderLegacy);
}
