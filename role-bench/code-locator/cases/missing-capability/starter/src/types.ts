export interface RefundRequest {
  readonly invoiceId: string;
  readonly amountCents: number;
}

/** Planned request shape for refunding many invoices at once. */
export interface BulkRefundRequest {
  readonly items: readonly RefundRequest[];
}
