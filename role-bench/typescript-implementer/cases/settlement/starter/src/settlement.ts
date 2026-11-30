import type { Ledger } from './ledger.ts';

export interface PaymentCallback {
  readonly paymentId: string;
  readonly orderId: string;
  readonly amountCents: number;
}

export type SettlementStatus = 'settled' | 'duplicate';

export interface SettlementResult {
  readonly status: SettlementStatus;
}

function assertValidCallback(callback: PaymentCallback): void {
  if (callback.paymentId.length === 0) {
    throw new RangeError('paymentId must not be empty');
  }
  if (!Number.isSafeInteger(callback.amountCents) || callback.amountCents <= 0) {
    throw new RangeError('amountCents must be a positive integer');
  }
}

export class SettlementService {
  private readonly settledPaymentIds = new Set<string>();

  private readonly ledger: Ledger;

  constructor(ledger: Ledger) {
    this.ledger = ledger;
  }

  async handleCallback(callback: PaymentCallback): Promise<SettlementResult> {
    assertValidCallback(callback);
    if (this.settledPaymentIds.has(callback.paymentId)) {
      return { status: 'duplicate' };
    }
    await this.ledger.credit({
      orderId: callback.orderId,
      amountCents: callback.amountCents,
      reference: callback.paymentId,
    });
    this.settledPaymentIds.add(callback.paymentId);
    return { status: 'settled' };
  }

  isSettled(paymentId: string): boolean {
    return this.settledPaymentIds.has(paymentId);
  }
}
