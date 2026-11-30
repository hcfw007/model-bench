import { Router } from '../../http/router.ts';
import { revokeOrder } from '../../handlers/revoke-order.ts';
import { findOrder } from '../../domain/order-store.ts';

export function ordersV2Router(): Router {
  return new Router()
    .get('/orders/:id', async (req) => ({ status: 200, body: findOrder(req.params.id ?? '') ?? null }))
    .post('/orders/:id/revoke', revokeOrder);
}
