import type { PaidEvent } from '../events/bus.ts';
import { ORDER_PAID } from '../events/names.ts';
import type { Plugin } from './types.ts';

export function sendReceipt(event: PaidEvent): void {
  process.stdout.write(`receipt ${event.orderId}\n`);
}

export const emailPlugin: Plugin = {
  name: 'email',
  register(bus) {
    bus.on(ORDER_PAID, sendReceipt);
  },
};
