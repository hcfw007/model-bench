import { LimitUnreadableError } from '../limit-doc.ts';
import type { LimitDoc } from '../limit-doc.ts';

export function readLimit(doc: LimitDoc): number {
  if (doc.perMinute === undefined) {
    throw new LimitUnreadableError(`tenant ${doc.tenantId}: perMinute missing`);
  }
  return doc.perMinute;
}
