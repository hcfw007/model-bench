import type { Ledger } from './ledger.ts';
import { applyPayment } from './payment-handler.ts';

export interface SettledPayment {
  readonly paymentId: string;
  readonly accountId: string;
  readonly amountMinor: number;
}

export interface ProviderApi {
  /** Every payment settled in the trailing 24 hours, whether or not a webhook already arrived. */
  listSettled(): Promise<readonly SettledPayment[]>;
}

export async function reconcile(provider: ProviderApi, ledger: Ledger): Promise<void> {
  for (const payment of await provider.listSettled()) {
    // site: J1
    await applyPayment(ledger, {
      noticeId: `recon:${payment.paymentId}`,
      paymentId: payment.paymentId,
      accountId: payment.accountId,
      amountMinor: payment.amountMinor,
    });
  }
}
