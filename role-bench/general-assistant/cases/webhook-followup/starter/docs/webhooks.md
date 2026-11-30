# Inbound webhook signatures

Every delivery carries a header `X-Signature` of comma-separated `key=value` fields, for example
`t=1767225600,v1=5f2b…,v1=9ac0…`.

- `t` is the send time in Unix seconds, written as a decimal integer (`/^\d+$/`). A header
  without a valid `t` is rejected.
- `v1` is `hex(HMAC-SHA256(secret, "<t>.<raw body>"))`. During secret rotation the sender emits
  one `v1` field per active secret, so a header may contain several `v1` fields. The delivery is
  valid if **any** `v1` matches.
- Unknown keys are ignored. Whitespace around keys and values is ignored.
- Reject when `|now - t| > 300` seconds, in either direction.
- The HMAC is computed over the raw request body exactly as received. Re-serialising parsed JSON
  changes the bytes and must not be done.
- Signature comparison must be constant-time (`crypto.timingSafeEqual`).
- `verifySignature` never throws for any header string: malformed input returns `false`.
- Secrets must never be written to logs.
