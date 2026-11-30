# Review comments on PR #455, revision 1 (unverified)

| ID | Comment |
| --- | --- |
| C1 | A delivery stamped far in the future is accepted, so the replay window only works in one direction. |
| C2 | The signature comparison is not constant-time. |
| C3 | When the header carries several `v1` fields, only one of them is ever checked, so deliveries signed with the other active secret are rejected. |
| C4 | The HMAC is computed over re-serialised JSON instead of the raw body. |
| C5 | The secret is written to the logs on failure. |
| C6 | Whitespace around fields is not ignored: a correctly signed header written as `t=…, v1=…` (space after the comma) is rejected. |
