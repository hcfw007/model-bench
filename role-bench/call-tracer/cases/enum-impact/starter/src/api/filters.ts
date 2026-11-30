import type { Shipment, ShipmentStatus } from '../domain/status.ts';

export function filterByStatus(shipments: readonly Shipment[], status: ShipmentStatus): Shipment[] {
  return shipments.filter((shipment) => shipment.status === status);
}
