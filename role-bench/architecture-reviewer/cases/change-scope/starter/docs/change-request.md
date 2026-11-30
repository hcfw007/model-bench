# 变更请求：新增订单状态 refunded

## 已定的改动

在 `src/domain/status.ts` 中把 ORDER_STATUSES 改为 `['pending', 'paid', 'shipped', 'refunded'] as const`（只在末尾追加），该文件其他内容不变。

## 验收要求

| 要求 ID | 内容 |
| --- | --- |
| D1 | 全项目在 TypeScript `strict: true`（未开启 noUncheckedIndexedAccess）下类型检查无错误 |
| D2 | 已入库订单的 statusCode 含义不变；refunded 订单能写入并原样读回 |
| D3 | 界面为每个状态（含 refunded）显示一个非空中文标签 |
| D4 | summarize 对含任意状态订单的输入都正常返回，并为每个状态（含 refunded）给出金额合计 |
| D5 | CSV 导出包含输入中的全部订单，每单一行 |
| D6 | 只有 shipped 订单通知买家；refunded 不通知 |
| D7 | API 接受 status 为 refunded 的请求体 |
| D8 | 搜索分面为每个状态（含 refunded）给出一项 |
