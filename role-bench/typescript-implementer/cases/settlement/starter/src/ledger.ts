export interface LedgerEntry {
  readonly orderId: string;
  readonly amountCents: number;
  readonly reference: string;
}

export interface Ledger {
  credit(entry: LedgerEntry): Promise<void>;
}
