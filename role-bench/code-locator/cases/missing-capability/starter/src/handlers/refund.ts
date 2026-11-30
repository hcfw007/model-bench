import { refundInvoice } from '../../packages/billing-core/src/refund.ts';
import type { RefundRequest } from '../types.ts';

export async function postRefund(body: RefundRequest): Promise<{ status: number; body: unknown }> {
  return { status: 200, body: refundInvoice(body.invoiceId, body.amountCents) };
}
