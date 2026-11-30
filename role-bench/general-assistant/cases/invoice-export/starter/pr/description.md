# PR #318: Invoice CSV export

Adds `exportInvoices(client, since)` used by the finance "Download invoices" button.

Requirements (from FIN-77):

1. Export every invoice **issued** at or after `since`. Edits to older invoices must not pull them in.
2. Large accounts must work: the biggest tenant has 80,000 invoices in scope.
3. Transient upstream failures are retried (up to 3 attempts per page); caller errors fail fast.
4. Output follows docs/csv.md exactly; finance imports it into their ledger tool.

Files: `src/export/paginate.ts`, `src/export/retry.ts`, `src/export/csv.ts`, `src/export/invoice-export.ts` (all new).
`src/export/types.ts` is existing code and unchanged.
