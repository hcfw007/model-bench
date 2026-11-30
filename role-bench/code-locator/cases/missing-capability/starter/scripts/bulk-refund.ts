// Operator CLI: reads "invoiceId,amountCents" lines from stdin and refunds each one locally.
import { readFileSync } from 'node:fs';

import { refundInvoice } from '../packages/billing-core/src/refund.ts';

for (const line of readFileSync(0, 'utf8').split('\n').filter(Boolean)) {
  const [invoiceId = '', amount = ''] = line.split(',');
  refundInvoice(invoiceId, Number(amount));
}
