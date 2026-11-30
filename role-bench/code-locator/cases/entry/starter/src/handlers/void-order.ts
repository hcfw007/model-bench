import type { Handler } from '../http/router.ts';
import { closeOrder } from '../domain/order-store.ts';

/** Back-office void by support staff. Not reachable by customers. */
export const voidOrder: Handler = async (req) => {
  const closed = closeOrder(req.params.id ?? '', 'staff_void');
  return closed ? { status: 200, body: closed } : { status: 404, body: null };
};
