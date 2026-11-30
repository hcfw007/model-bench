import type { Ledger, PaymentNotice } from './ledger.ts';

/**
 * Applies one payment notice. Called by the webhook route and by the reconcile job.
 * The ledger credit is idempotent per (accountId, noticeId).
 */
export async function applyPayment(ledger: Ledger, notice: PaymentNotice): Promise<void> {
  // site: H1
  await ledger.credit(notice.accountId, notice.amountMinor, notice.noticeId);
}
