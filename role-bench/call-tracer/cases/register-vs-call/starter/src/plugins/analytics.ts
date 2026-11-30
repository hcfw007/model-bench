import type { PaidEvent } from '../events/bus.ts';
import { ORDER_PAID_V1 } from '../events/names.ts';
import type { Plugin } from './types.ts';

export function trackPaid(event: PaidEvent): void {
  process.stdout.write(`track paid ${event.orderId}\n`);
}

export const analyticsPlugin: Plugin = {
  name: 'analytics',
  register(bus) {
    bus.on(ORDER_PAID_V1, trackPaid);
  },
};
