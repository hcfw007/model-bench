/**
 * Rate-limit documents are stored in a shared collection and read on every request.
 * A document keeps whatever keys its last writer put in it; nothing else rewrites it
 * except the jobs in src/jobs/.
 */
export interface LimitDoc {
  readonly tenantId: string;
  /** Legacy key: requests per minute. */
  readonly perMinute?: number;
  /** Current key: the same limit expressed as a window. */
  readonly window?: { readonly requests: number; readonly seconds: 60 };
}

export class LimitUnreadableError extends Error {
  override readonly name = 'LimitUnreadableError';
}
