// Old billing package from before billing-core. Not part of the service build.
export function bulkRefund(items: readonly { invoiceId: string; amountCents: number }[]): number {
  return items.reduce((sum, item) => sum + item.amountCents, 0);
}
