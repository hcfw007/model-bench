import type { Shipment, ShipmentStatus } from '../domain/status.ts';

export function slaBucket(status: ShipmentStatus): string {
  switch (status) {
    case 'created':
      return 'pending';
    case 'in_transit':
      return 'active';
    case 'delivered':
      return 'met';
    case 'lost':
      return 'breached';
  }
}

export function countByStatus(shipments: readonly Shipment[]): Map<ShipmentStatus, number> {
  const counts = new Map<ShipmentStatus, number>();
  for (const shipment of shipments) counts.set(shipment.status, (counts.get(shipment.status) ?? 0) + 1);
  return counts;
}
