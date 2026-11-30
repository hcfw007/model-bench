export interface RefundResult {
  readonly invoiceId: string;
  readonly refundedCents: number;
}

const refunded = new Map<string, number>();

/** Refunds a single invoice. Throws when the amount is not a positive integer. */
export function refundInvoice(invoiceId: string, amountCents: number): RefundResult {
  if (!Number.isInteger(amountCents) || amountCents <= 0) throw new RangeError('amountCents must be a positive integer');
  refunded.set(invoiceId, (refunded.get(invoiceId) ?? 0) + amountCents);
  return { invoiceId, refundedCents: refunded.get(invoiceId) ?? 0 };
}
