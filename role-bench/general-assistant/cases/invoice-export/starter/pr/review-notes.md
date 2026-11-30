# Draft review notes for PR #318 (unverified)

A teammate skimmed the PR and left these suspicions before going on leave.
None of them has been checked against the code or the docs yet.

| ID | Suspicion |
| --- | --- |
| R1 | The export selects invoices by the wrong timestamp, so the set of exported invoices does not match FIN-77. |
| R2 | `MAX_PAGES = 500` is too small for the largest tenant; the export will throw before reaching the last page. |
| R3 | Rate-limit responses from upstream are not retried, so a busy hour fails the whole export. |
| R4 | `withRetry` makes one call too many: with `attempts = 3` it calls upstream four times. |
| R5 | A memo containing a line break produces a broken CSV record. |
| R6 | Negative amounts (credit notes) are formatted with one decimal, e.g. `-12.5`. |
| R7 | Caller errors such as 401 are retried, wasting two extra calls before failing. |
| R8 | The file does not end with `\r\n` after the last record, which violates the CSV format. |
