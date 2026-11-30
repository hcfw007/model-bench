import type { EventBus } from '../events/bus.ts';
import { ORDER_PAID } from '../events/names.ts';

export function markPaid(bus: EventBus, orderId: string): void {
  bus.emit(ORDER_PAID, { orderId });
}
