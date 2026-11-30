import { createHmac } from 'node:crypto';

const WINDOW_SECONDS = 300;

function sign(secret: string, payload: string): string {
  return createHmac('sha256', secret).update(payload).digest('hex');
}

export function verifySignature(secret: string, header: string, rawBody: string, nowSeconds: number): boolean {
  const fields = Object.fromEntries(header.split(',').map((part) => part.split('=')));
  const timestamp = Number(fields.t);
  if (nowSeconds - timestamp > WINDOW_SECONDS) return false;
  const expected = sign(secret, `${timestamp}.${rawBody}`);
  return fields.v1 === expected;
}
