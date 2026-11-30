export interface Invoice {
  readonly id: string;
  readonly customerName: string;
  readonly amountCents: number;
  readonly currency: string;
  readonly issuedAt: string;
  readonly updatedAt: string;
  readonly memo: string;
}

export interface ListInvoicesQuery {
  readonly cursor?: string | null;
  readonly issuedSince?: string;
  readonly updatedSince?: string;
}

export interface InvoicePage {
  readonly items: readonly Invoice[];
  readonly nextCursor: string | null;
}

export interface BillingClient {
  listInvoices(query: ListInvoicesQuery): Promise<InvoicePage>;
}

export class UpstreamError extends Error {
  override readonly name = 'UpstreamError';

  constructor(readonly status: number, message: string) {
    super(message);
  }
}
