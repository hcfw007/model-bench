import { MalformedEventError } from '../../event.ts';
import type { ChargeGateway, PaidEvent } from '../../event.ts';

export async function handlePaid(gateway: ChargeGateway, event: PaidEvent): Promise<void> {
  if (event.schema === 2 && event.amount !== undefined) {
    // site: K3
    await gateway.charge(event.orderId, event.amount.minor, event.amount.currency);
    return;
  }
  await handleLegacy(gateway, event);
}

async function handleLegacy(gateway: ChargeGateway, event: PaidEvent): Promise<void> {
  // site: K4
  const amountCents = event.amountCents;
  if (typeof amountCents !== 'number' || !Number.isInteger(amountCents)) {
    throw new MalformedEventError(`order ${event.orderId}: amountCents missing`);
  }
  // site: K5
  await gateway.charge(event.orderId, amountCents, 'CNY');
}
