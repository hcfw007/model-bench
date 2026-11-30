import assert from 'node:assert/strict';
import { test } from 'node:test';

import { postRefund } from './handlers/refund.ts';

test('refunds one invoice', async () => {
  const res = await postRefund({ invoiceId: 'inv-1', amountCents: 100 });
  assert.equal(res.status, 200);
});
