import type { LimitDoc } from '../limit-doc.ts';

/** One-shot job B: rewrites every document that exists when it runs. */
export function fillWindow(doc: LimitDoc): LimitDoc {
  if (doc.window !== undefined || doc.perMinute === undefined) return doc;
  return { ...doc, window: { requests: doc.perMinute, seconds: 60 } };
}
