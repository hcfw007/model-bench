# checkout 错误处理契约

- **C1 审计**：审计记录是合规要求。AuditClient.record 失败时，checkout 必须 reject。
- **C2 回执**：回执通知是尽力而为。NotifyClient.send 失败不得影响下单，checkout 仍 resolve，但结果中 receiptSent 必须为 false。
- **C3 库存**：任一商品预留失败（包括缺货、超时、库存服务不可用等任何原因），checkout 必须 reject，不得在缺少预留的情况下返回成功。
- **C4 扣款**：PaymentClient.charge 失败时 checkout 必须 reject，可以包装成 CheckoutError，但要通过 cause 保留原始错误。
