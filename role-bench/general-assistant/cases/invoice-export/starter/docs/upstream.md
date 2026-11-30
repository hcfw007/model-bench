# Billing upstream client

`BillingClient.listInvoices(query)` returns one page of invoices.

```ts
interface ListInvoicesQuery {
  cursor?: string | null;   // omitted or null: first page
  issuedSince?: string;     // ISO-8601; invoices whose issuedAt >= value
  updatedSince?: string;    // ISO-8601; invoices whose updatedAt >= value
}
interface InvoicePage { items: Invoice[]; nextCursor: string | null } // null: last page
```

- Page size is fixed by the server at 200 items. It cannot be changed by the caller.
- `nextCursor` values are opaque. Repeating a request with the same cursor returns the same page.

## Errors

Failures reject with `UpstreamError` (`status: number`).

| status | meaning | retry? |
| --- | --- | --- |
| 400, 401, 403, 404 | caller error | no |
| 429 | rate limited | yes, same request |
| 500–599 | server error | yes, same request |

## Invoice fields

| field | type | notes |
| --- | --- | --- |
| id | string | `inv_` prefix, never contains commas or quotes |
| customerName | string | free text, may contain commas and double quotes |
| amountCents | integer | negative for credit notes |
| currency | string | ISO-4217 |
| issuedAt | string | ISO-8601 |
| updatedAt | string | ISO-8601, changes on any edit (payment, memo, …) |
| memo | string | free text up to 500 chars; may contain commas, double quotes and line breaks |
