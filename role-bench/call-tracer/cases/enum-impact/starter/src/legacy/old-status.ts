// v1 carrier integration with its own status vocabulary. Not imported anywhere since the v2 migration.
export type LegacyStatus = 'NEW' | 'MOVING' | 'DONE' | 'MISSING';

export const LEGACY_TO_TEXT: Record<LegacyStatus, string> = {
  NEW: 'created',
  MOVING: 'in_transit',
  DONE: 'delivered',
  MISSING: 'lost',
};

export function legacyLabel(status: LegacyStatus): string {
  switch (status) {
    case 'NEW':
      return 'New';
    case 'MOVING':
      return 'Moving';
    case 'DONE':
      return 'Done';
    case 'MISSING':
      return 'Missing';
  }
}
