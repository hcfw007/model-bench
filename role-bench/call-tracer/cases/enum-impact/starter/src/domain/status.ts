export type ShipmentStatus = 'created' | 'in_transit' | 'delivered' | 'lost';

export interface Shipment {
  readonly id: string;
  readonly status: ShipmentStatus;
  readonly updatedAt: number;
}

export const TERMINAL_STATUSES: readonly ShipmentStatus[] = ['delivered', 'lost'];

export function assertNever(value: never): never {
  throw new Error(`unexpected value: ${String(value)}`);
}
