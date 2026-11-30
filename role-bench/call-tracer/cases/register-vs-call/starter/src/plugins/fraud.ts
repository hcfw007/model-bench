import type { PaidEvent } from '../events/bus.ts';
import { ORDER_PAID } from '../events/names.ts';
import type { Plugin } from './types.ts';

/** Warm-up check: only the first paid order after boot is screened synchronously. */
export function screenFirstOrder(event: PaidEvent): void {
  process.stdout.write(`fraud screen ${event.orderId}\n`);
}

export const fraudPlugin: Plugin = {
  name: 'fraud',
  register(bus) {
    bus.once(ORDER_PAID, screenFirstOrder);
  },
};
