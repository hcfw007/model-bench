import { assertNever, type ShipmentStatus } from './status.ts';

export function nextStatuses(status: ShipmentStatus): readonly ShipmentStatus[] {
  switch (status) {
    case 'created':
      return ['in_transit', 'lost'];
    case 'in_transit':
      return ['delivered', 'lost'];
    case 'delivered':
    case 'lost':
      return [];
    default:
      return assertNever(status);
  }
}

export function isTerminal(status: ShipmentStatus): boolean {
  return status === 'delivered' || status === 'lost';
}
