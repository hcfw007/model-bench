import { sendReminders } from '../../packages/billing-core/src/reminders.ts';

export async function postReminders(body: { invoiceIds: string[] }): Promise<{ status: number; body: unknown }> {
  return { status: 202, body: { queued: sendReminders(body.invoiceIds) } };
}
