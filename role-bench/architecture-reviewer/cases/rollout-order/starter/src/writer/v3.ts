import type { LimitDoc } from '../limit-doc.ts';

export function writeLimit(tenantId: string, requestsPerMinute: number): LimitDoc {
  return { tenantId, window: { requests: requestsPerMinute, seconds: 60 } };
}
