# order.paid 混部说明

- 生产方 order-api 有三个版本，`src/order-api/v{1,2,3}/paid-event.ts` 是各版本发布 order.paid 时调用的 buildPaidEvent。
- 消费方 billing-worker 有两个版本，`src/billing-worker/v{1,2}/handle-paid.ts` 是各版本处理 order.paid 时调用的 handlePaid。
- 滚动发布期间，任一版本的生产方发出的消息都可能被任一版本的消费方取到。消息在队列中原样传递 buildPaidEvent 的返回对象，不经过任何转换。
- 生产方在 buildPaidEvent 抛错时不发布消息；消费方在 handlePaid reject 时不扣款。

## 待评估的两笔订单（证据）

| 证据 ID | 订单 |
| --- | --- |
| O1 | `{ id: 'o-1', amountMinor: 1999, currency: 'CNY' }` |
| O2 | `{ id: 'o-2', amountMinor: 1999, currency: 'USD' }` |
