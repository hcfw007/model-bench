import type { LimitDoc } from '../limit-doc.ts';

export function writeLimit(tenantId: string, requestsPerMinute: number): LimitDoc {
  return { tenantId, perMinute: requestsPerMinute };
}
