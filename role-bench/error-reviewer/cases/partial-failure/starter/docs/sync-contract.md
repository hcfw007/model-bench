# syncTenants 汇总契约

一个租户「同步成功」当且仅当它的 pullChanges 和 pushChanges 都 resolve；任一 reject 即该租户失败。

- synced：同步成功的租户 id，按输入顺序。
- failed：每个失败租户一项，tenantId 是该租户自己的 id，reason 是导致它失败的那次调用的错误 message，按输入顺序。
- applied：所有同步成功租户的变更条数之和。
- status：没有失败为 "ok"；全部失败为 "failed"；其余为 "partial"。
