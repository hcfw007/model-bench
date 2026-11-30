# Password reset tokens

## Issuing

A token is 32 random bytes encoded as base64url without padding (43 characters).
Only `sha256(token)` as lowercase hex is stored, under key `digest`, together with
`userId` and `expiresAt` (epoch milliseconds, issue time + 30 minutes).

## Verifying

1. Trim surrounding whitespace from the presented token (mail clients append spaces and line breaks).
   A token that is not 43 base64url characters after trimming is invalid.
2. Look up the record by `sha256(token)`. Because the lookup key is the digest, no secret is
   compared in application code and constant-time comparison is not required.
3. The token is valid while `now < expiresAt`. At `now === expiresAt` it is expired.
4. A token is single use. `TokenStore.consume(digest)` is an atomic compare-and-delete: it returns
   `true` for exactly one caller and `false` for every other caller, including concurrent ones.
5. Every failure (unknown, malformed, expired, already used) returns the same `invalid_token`
   result. Callers must not be able to tell the cases apart.

## Housekeeping

Expired records are removed by the store's own TTL sweeper. The verifier does not delete them.

## Clock

All time reads go through the injected `Clock` so tests can control time.
