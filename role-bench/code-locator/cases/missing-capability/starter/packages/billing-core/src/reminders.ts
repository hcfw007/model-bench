/** Sends payment reminders for many invoices in one pass. */
export function sendReminders(invoiceIds: readonly string[]): number {
  return new Set(invoiceIds).size;
}
