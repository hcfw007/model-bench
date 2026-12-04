# 岗位选型成绩：direct-v1 · 2026-12-03

GPT-6.2 Sol、GPT-6.2 Astra、Kimi K3.1 Pro 和 DeepSeek V4.1 Flash 均通过 **35/35** 题，在九个岗位的正确率上并列。此次为串行单次直跑，所有候选均为 `high`；同一岗位共用同一快照，没有父模型。此表不计入 v1.1 正式榜。

## 每个模型的结果

| 实际模型 ID | 通过 | 失败 | 无效 |
|---|---:|---:|---:|
| `openai/gpt-6.2-sol` | 35 | 0 | 0 |
| `openai/gpt-6.2-astra` | 35 | 0 | 0 |
| `volc-c/kimi-k3.1-pro` | 35 | 0 | 0 |
| `volc-c/deepseek-v4.1-flash` | 35 | 0 | 0 |
| `volc-c/deepseek-v4.1-flash-economy` | 33 | 1 | 1 |
| `volc-c/glm-5.3` | 29 | 6 | 0 |
| `volc-c/glm-5.3-flash` | 27 | 8 | 0 |
| **总计** | **229** | **15** | **1** |

## 分岗位成绩

表内是岗位分（百分制），不是跨岗位总分。通用工程助手按审查 45%、发布 35%、诊断 20% 加权；其他岗位各题等权。`—` 表示缺少有效样本，不给该岗位打分。

| 岗位（题数） | Sol | Astra | Kimi Pro | DeepSeek Flash | Flash Economy | GLM | GLM Flash | 全部通过者中，本轮每题中位耗时最短 |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| TypeScript 实现（4） | 100 | 100 | 100 | 100 | — | 100 | 100 | GLM · 41.4 秒 |
| Go 实现（4） | 100 | 100 | 100 | 100 | 100 | 100 | 75 | GLM · 37.0 秒 |
| 通用工程（6） | 100 | 100 | 100 | 100 | 100 | 55 | 70 | DeepSeek Flash · 24.6 秒 |
| 错误传播审查（4） | 100 | 100 | 100 | 100 | 100 | 75 | 100 | GLM Flash · 13.9 秒 |
| 架构评审（4） | 100 | 100 | 100 | 100 | 75 | 100 | 75 | GLM · 17.2 秒 |
| 代码检索（3） | 100 | 100 | 100 | 100 | 100 | 100 | 100 | Flash Economy · 18.9 秒 |
| 调用链分析（3） | 100 | 100 | 100 | 100 | 100 | 33.3 | 0 | Kimi Pro · 32.7 秒 |
| 任务协调（4） | 100 | 100 | 100 | 100 | 100 | 100 | 100 | DeepSeek Flash · 12.4 秒 |
| 故障调查（3） | 100 | 100 | 100 | 100 | 100 | 100 | 66.7 | GLM · 8.3 秒 |

Flash Economy 在架构题 `version-matrix` 判分失败；TypeScript 题 `settlement` 超时，其余三道 TypeScript 题均通过。耗时取候选 CLI 各轮用时之和，不含隐藏判分；每题只跑一次，不能据此认定稳定的速度优势。

## 快照记录

批次 `roles-direct-20261203-193339`。下列为各岗位的 `snapshotDigest`，可用 `--expect-snapshot` 核对同岗位后续运行。

| 岗位 | SHA-256 |
|---|---|
| `typescript-implementer` | `1e23ea6790108a7c5963ed48d895be947b3920afb4b3213d89f871596e026a82` |
| `go-implementer` | `8ccfcc7a1a965649459d53ce58ffc0f0dc6766e99355af7601d45b382e1c2d74` |
| `general-assistant` | `04192cb4b6e48a684b3d621c1029b7eca8186cce272b3a2c72fa2a60d3469857` |
| `error-reviewer` | `e1b62f0be707f1a7543b91aed07ab4794feb1b3962052dc1fe4394b7b0ef2505` |
| `architecture-reviewer` | `0b7a6416d91ab333cee43afb9f5631e7425bc5a3e0aadb4ec57e0067d7b81194` |
| `code-locator` | `92757cceb061ee802c5e839d809bf91638a64366e51e732c4d35bb484536a3f2` |
| `call-tracer` | `546baf1531176d18dfa233aee4c6f915f941aa132f2cb28d4833fdff2c00a301` |
| `task-coordinator` | `de923619bdb278c22cc9f1288f8a1192a98f9c6905dffd22530911173a4dd5ef` |
| `incident-investigator` | `375f8a795401752b2c76c99274c6830bb33fb1c7948fc4dc868f46b9e878a3f8` |
