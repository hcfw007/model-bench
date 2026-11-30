import { MalformedEventError } from '../../event.ts';
import type { ChargeGateway, PaidEvent } from '../../event.ts';

export async function handlePaid(gateway: ChargeGateway, event: PaidEvent): Promise<void> {
  // site: K1
  const amountCents = event.amountCents;
  if (typeof amountCents !== 'number' || !Number.isInteger(amountCents)) {
    throw new MalformedEventError(`order ${event.orderId}: amountCents missing`);
  }
  // site: K2
  await gateway.charge(event.orderId, amountCents, 'CNY');
}
