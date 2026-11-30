import type { PaidEvent } from '../events/bus.ts';
import { ORDER_PAID } from '../events/names.ts';
import type { Plugin } from './types.ts';

export function awardPoints(event: PaidEvent): void {
  process.stdout.write(`points ${event.orderId}\n`);
}

export function notifyTierChange(event: PaidEvent): void {
  process.stdout.write(`tier ${event.orderId}\n`);
}

export const loyaltyPlugin: Plugin = {
  name: 'loyalty',
  register(bus) {
    bus.on(ORDER_PAID, awardPoints);
    bus.on(ORDER_PAID, notifyTierChange);
  },
};
