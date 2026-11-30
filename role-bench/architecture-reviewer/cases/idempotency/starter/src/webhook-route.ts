import type { Ledger, PaymentNotice } from './ledger.ts';
import { applyPayment } from './payment-handler.ts';

/** One instance of this class lives in each webhook process. */
export class WebhookRoute {
  private readonly seenNoticeIds = new Set<string>();

  constructor(private readonly ledger: Ledger) {}

  async handle(notice: PaymentNotice): Promise<200> {
    // site: W1
    if (this.seenNoticeIds.has(notice.noticeId)) return 200;
    await applyPayment(this.ledger, notice);
    this.seenNoticeIds.add(notice.noticeId);
    return 200;
  }
}
