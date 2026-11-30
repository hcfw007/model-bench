import type { Invoice } from './types.ts';

const HEADER = ['id', 'customer', 'amount', 'currency', 'issued_at', 'memo'] as const;
const RECORD_SEPARATOR = '\r\n';

export function escapeCell(value: string): string {
  if (!value.includes(',') && !value.includes('"')) return value;
  return `"${value.replaceAll('"', '""')}"`;
}

function formatAmount(amountCents: number): string {
  return (amountCents / 100).toFixed(2);
}

export function toCsv(invoices: readonly Invoice[]): string {
  const rows = invoices.map((invoice) => [
    invoice.id,
    invoice.customerName,
    formatAmount(invoice.amountCents),
    invoice.currency,
    invoice.issuedAt,
    invoice.memo,
  ].map(escapeCell).join(','));
  return [HEADER.join(','), ...rows].join(RECORD_SEPARATOR);
}
