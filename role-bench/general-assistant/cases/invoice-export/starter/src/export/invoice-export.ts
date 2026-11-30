import { toCsv } from './csv.ts';
import { collectAll } from './paginate.ts';
import { withRetry } from './retry.ts';
import { UpstreamError } from './types.ts';
import type { BillingClient } from './types.ts';

const MAX_PAGES = 500;
const ATTEMPTS_PER_PAGE = 3;

export function isTransient(error: unknown): boolean {
  return error instanceof UpstreamError && error.status >= 500;
}

export async function exportInvoices(client: BillingClient, since: Date): Promise<string> {
  const updatedSince = since.toISOString();
  const invoices = await collectAll(
    (cursor) => withRetry(() => client.listInvoices({ cursor, updatedSince }), ATTEMPTS_PER_PAGE, isTransient),
    MAX_PAGES,
  );
  return toCsv(invoices);
}
