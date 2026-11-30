import { featureFlags } from '../flags.ts';

/** Bulk export: streams many invoices as one CSV download. */
export async function getInvoicesCsv(invoiceIds: readonly string[]): Promise<{ status: number; body: string }> {
  if (!featureFlags.csvExport) return { status: 404, body: '' };
  return { status: 200, body: ['id', ...invoiceIds].join('\n') };
}
