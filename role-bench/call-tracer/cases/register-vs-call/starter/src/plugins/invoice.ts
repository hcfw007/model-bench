import type { PaidEvent } from '../events/bus.ts';
import { ORDER_PAID, ORDER_REFUNDED } from '../events/names.ts';
import type { Plugin } from './types.ts';

export function issueInvoice(event: PaidEvent): void {
  process.stdout.write(`invoice ${event.orderId}\n`);
}

export function voidInvoice(event: PaidEvent): void {
  process.stdout.write(`void invoice ${event.orderId}\n`);
}

export const invoicePlugin: Plugin = {
  name: 'invoice',
  register(bus) {
    bus.on(ORDER_PAID, issueInvoice);
    bus.on(ORDER_REFUNDED, voidInvoice);
  },
};
