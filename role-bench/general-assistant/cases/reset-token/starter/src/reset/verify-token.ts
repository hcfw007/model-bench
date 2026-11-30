import { createHash } from 'node:crypto';

import type { Clock, TokenStore } from './store.ts';

export type VerifyResult =
  | { readonly ok: true; readonly userId: string }
  | { readonly ok: false; readonly reason: 'invalid_token' };

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const INVALID: VerifyResult = { ok: false, reason: 'invalid_token' };

function digestOf(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export async function verifyResetToken(
  store: TokenStore,
  clock: Clock,
  presented: string,
): Promise<VerifyResult> {
  const token = presented.trim();
  if (!TOKEN_PATTERN.test(token)) return INVALID;
  const digest = digestOf(token);
  const record = await store.find(digest);
  if (record === null) return INVALID;
  if (clock.now() >= record.expiresAt) return INVALID;
  if (!(await store.consume(digest))) return INVALID;
  return { ok: true, userId: record.userId };
}
