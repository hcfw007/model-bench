import { Router } from '../http/router.ts';
import { voidOrder } from '../handlers/void-order.ts';

export function adminRouter(): Router {
  return new Router().post('/orders/:id/void', voidOrder);
}
