import { LimitUnreadableError } from '../limit-doc.ts';
import type { LimitDoc } from '../limit-doc.ts';

export function readLimit(doc: LimitDoc): number {
  if (doc.window === undefined) {
    throw new LimitUnreadableError(`tenant ${doc.tenantId}: window missing`);
  }
  return doc.window.requests;
}
