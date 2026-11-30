import type { LimitDoc } from '../limit-doc.ts';

/** One-shot job R: rewrites every document that exists when it runs. */
export function fillPerMinute(doc: LimitDoc): LimitDoc {
  if (doc.perMinute !== undefined || doc.window === undefined) return doc;
  return { ...doc, perMinute: doc.window.requests };
}
