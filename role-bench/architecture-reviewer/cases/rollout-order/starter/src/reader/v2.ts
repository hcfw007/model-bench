import { LimitUnreadableError } from '../limit-doc.ts';
import type { LimitDoc } from '../limit-doc.ts';

export function readLimit(doc: LimitDoc): number {
  if (doc.window !== undefined) return doc.window.requests;
  if (doc.perMinute !== undefined) return doc.perMinute;
  throw new LimitUnreadableError(`tenant ${doc.tenantId}: no limit key`);
}
