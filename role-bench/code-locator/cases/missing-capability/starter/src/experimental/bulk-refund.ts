import { refundInvoice, type RefundResult } from '../../packages/billing-core/src/refund.ts';

/** Prototype: refunds several invoices from one request. Behind no route yet. */
export function bulkRefund(items: readonly { invoiceId: string; amountCents: number }[]): RefundResult[] {
  return items.map((item) => refundInvoice(item.invoiceId, item.amountCents));
}
