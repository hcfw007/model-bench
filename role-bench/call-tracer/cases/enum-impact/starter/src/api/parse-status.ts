import type { ShipmentStatus } from '../domain/status.ts';

const ACCEPTED = new Set<string>(['created', 'in_transit', 'delivered', 'lost']);

/** Validates the `status` query parameter coming from carriers' webhooks. */
export function parseStatus(raw: string): ShipmentStatus {
  if (!ACCEPTED.has(raw)) throw new RangeError(`unknown status: ${raw}`);
  return raw as ShipmentStatus;
}
