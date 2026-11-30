import type { ShipmentStatus } from '../../src/domain/status.ts';

interface BadgeStyle {
  readonly label: string;
  readonly color: string;
}

export const BADGE_STYLES = {
  created: { label: 'Created', color: 'gray' },
  in_transit: { label: 'In transit', color: 'blue' },
  delivered: { label: 'Delivered', color: 'green' },
  lost: { label: 'Lost', color: 'red' },
} satisfies Record<ShipmentStatus, BadgeStyle>;

export function badgeText(status: ShipmentStatus): string {
  return status.replace('_', ' ').toUpperCase();
}
