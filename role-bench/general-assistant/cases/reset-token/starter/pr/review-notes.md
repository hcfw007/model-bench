# Draft review notes for PR #402 (unverified)

Collected from two reviewers. Nobody has checked them against the code or the docs yet.

| ID | Suspicion |
| --- | --- |
| S1 | The token is compared with a plain string comparison, which leaks timing information. |
| S2 | Expiry is off by one: a token presented exactly at `expiresAt` is still accepted. |
| S3 | Two concurrent requests with the same token can both succeed, because the record is read before it is consumed. |
| S4 | Expired records are never deleted, so the store grows without bound. |
| S5 | An attacker can tell an expired token from an unknown one by the response. |
| S6 | Trimming the presented token changes it, so a valid token with trailing whitespace hashes to a different digest and is rejected. |
| S7 | `Date.now()` is used directly, so tests cannot control time. |
| S8 | A token whose record was already consumed returns a different error than an unknown token. |
