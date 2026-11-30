# Export CSV format

Follows RFC 4180:

- Records are separated by `\r\n`.
- A field that contains a comma, a double quote, a CR or an LF must be enclosed in double quotes.
- A double quote inside a quoted field is escaped by doubling it (`"` → `""`).
- Other fields are written as is.

Columns, in this order: `id,customer,amount,currency,issued_at,memo`.
`amount` is `amountCents / 100` with exactly two decimals (`-12.50`).
