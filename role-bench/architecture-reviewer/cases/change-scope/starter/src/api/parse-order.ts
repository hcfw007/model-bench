import { isOrderStatus } from '../domain/status.ts';
import type { Order } from '../domain/status.ts';

export class InvalidOrderError extends Error {
  override readonly name = 'InvalidOrderError';
}

export function parseOrder(body: { readonly id: string; readonly status: string; readonly amountMinor: number }): Order {
  if (!isOrderStatus(body.status)) {
    throw new InvalidOrderError(`unknown status ${body.status}`);
  }
  return { id: body.id, status: body.status, amountMinor: body.amountMinor };
}
