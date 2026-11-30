import type { ShipmentStatus } from '../domain/status.ts';

export function shouldNotify(status: ShipmentStatus): boolean {
  switch (status) {
    case 'delivered':
    case 'lost':
      return true;
    default:
      return false;
  }
}
