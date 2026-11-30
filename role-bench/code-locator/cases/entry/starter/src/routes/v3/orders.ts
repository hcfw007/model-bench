import { Router } from '../../http/router.ts';
import { cancelOrder } from '../../handlers/cancel-order-v3.ts';

export function ordersV3Router(): Router {
  return new Router().post('/orders/:id/cancel', cancelOrder);
}
