export interface PaymentNotice {
  readonly noticeId: string;
  readonly paymentId: string;
  readonly accountId: string;
  readonly amountMinor: number;
}

export type CreditOutcome = 'applied' | 'duplicate';

/**
 * Owned by the ledger team; this repository cannot change it.
 * The ledger is shared by every instance and job and persists its dedupe records durably:
 * a second credit with the same (accountId, idempotencyKey) changes nothing and resolves 'duplicate'.
 */
export interface Ledger {
  credit(accountId: string, amountMinor: number, idempotencyKey: string): Promise<CreditOutcome>;
}
