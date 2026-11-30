# 子 agent 岗位选型

每次比较一个岗位。固定父模型、权限、岗位指令和仓库版本，只变更子模型。父会话只派发；执行归属由子会话轨迹核验。35 道合成题共 50 个逐轮检查点，按岗位分开计分，公开岗位名与本机实际 agent 名无关。

| 岗位 / 目录 | 题数 | 观察什么 |
|---|---:|---|
| [TypeScript 实现工程师](typescript-implementer/README.md) | 4 | 可选字段透传、旧协议移植、并发回调和续修回归 |
| [通用工程助手](general-assistant/cases/) | 6 | 有缺陷/干净/已修复候选的评审、实际交付状态、CI 诊断 |
| [错误传播审查员](error-reviewer/cases/) | 4 | 下游错误在哪一步丢失，是否造成假成功；能否放行正常降级 |
| [跨服务架构评审员](architecture-reviewer/cases/) | 4 | 混部兼容、升级与回滚顺序、幂等归属、最小变更范围 |
| [Go 实现工程师](go-implementer/cases/) | 4 | 对外错误契约、回滚、取消传播、并发幂等 |
| [代码检索员](code-locator/cases/) | 3 | 找对真实入口、在役实现和能力搜索范围 |
| [调用链分析员](call-tracer/cases/) | 3 | 核对真实调用边、区分注册与运行、找全受影响消费者 |
| [任务协调员](task-coordinator/cases/) | 4 | 按固定下属回执派工、复审、停止或升级阻塞 |
| [故障调查员](incident-investigator/cases/) | 3 | 跨日志、状态、指标取证；排除同窗噪声，证据不足时保留未定结论 |

## 运行一个样本

需要 Node.js 24、本机可用的 OpenCode 和可读会话数据库。Go 岗位需要与题目 `go.mod` 兼容的本地 Go、可用的 cgo/race 工具链，以及网络隔离支持（macOS `sandbox-exec` 或 Linux 可用的用户和网络命名空间 `unshare`）。评分环境不可用时记为无效样本。项目不需要安装 npm 依赖。

1. 每个岗位用独立环境变量映射本机子 agent，形式为 `ROLE_BENCH_AGENT_<大写岗位名>`，连字符换成下划线。例如 `ROLE_BENCH_AGENT_GO_IMPLEMENTER`、`ROLE_BENCH_AGENT_TASK_COORDINATOR`。用 `export` 将它设为本机实际 ID，不要把映射提交到仓库。原 TypeScript 入口的 `ROLE_BENCH_AGENT` 仅兼容该岗位。
2. 将 `CANDIDATE` 与 `DISPATCHER` 设为 `bench.config.jsonc` 中登记的模型 ID。选择相同的 dispatcher 比较不同候选。
3. 将 `ROLE` 设为上表链接中的公开目录名（如 `typescript-implementer`），从其 `cases/` 目录选择子目录名作为 `CASE`（如 `settlement`）。一次命令只运行一个样本；`--run` 会真实调用模型。

```sh
node role-bench/run.ts "$ROLE" \
  --case "$CASE" --model "$CANDIDATE" --dispatcher "$DISPATCHER" --run
```

例如，`ROLE=typescript-implementer`、`CASE=settlement` 测并发结算与续修；`ROLE=task-coordinator`、`CASE=blocked` 测多轮复审达到上限时是否停止派工。入口按 `ROLE` 选择对应的本机映射。

`case.json` 指定可见题面、可改路径和每轮任务；临时工作目录从 `starter/` 创建。实现题比较真实文件并运行隐藏行为检查。只读题要求从材料中推导结构化答案；协调题逐轮注入固定回执，测的是协调员作出的决定，不受其他模型工作质量影响。`gold.json` 与 `grader/` 属于评测者，均不复制到被测工作目录。

只读题用 `read`、`grep`、`glob` 或 `list` 在题目工作目录内查证，最终只交题面指定的 JSON。对象键的顺序不计分；数组顺序按各题约定。实现题可以在允许范围内编辑代码，按检查点保存的净改动和运行时行为评分。

## 怎样比较结果

把每次命令的标准输出单独保存为一个 JSON 文件，每个样本只保存一次。按岗位和题库版本使用独立结果目录，例如 `reports/roles/<role>/`。逐题看通过数、有效数和无效数；同一题多轮只算一票。对续修题区分「第一轮正确」「第二轮新要求正确」和「第二轮重跑旧行为仍然正确」。

例如，比较两款模型在 `code-locator` 上的表现：用同一个派发模型，分别运行该目录的三道题，每题独立重复三次，共保存 18 份原始结果。用样本序号区分文件，避免用第二次结果覆盖第一次。采集无效的 JSON 也应保留；不要只保存通过样本。

```sh
node role-bench/summarize.ts "$ROLE" "reports/roles/$ROLE"
```

通用工程助手同时报告审查、发布、诊断三个分项，岗位综合分按 45%、35%、20% 加权。其余岗位各题等权。保持每个候选的题集和重复数相同；比较之前单列无效样本，别把模型或派发器不匹配算成实现错误。耗时、token 与正确率分开看，子会话各轮的累计 token 不可重复相加。这些成绩与主基准正式榜无关。

汇总 JSON 的 `groups` 保留每题明细，`rankings` 只列题目齐全且各题有效次数一致的组，按相同派发模型和重复数分榜；分值范围是 0–1。无效且不能确认模型归属的样本另列在 `unattributedInvalid`。

比较耗时优先看 `successMedianDispatchMs`，其中包含父模型派发和等待子模型的时间。`successMedianDurationMs` 还包含工作目录准备和隐藏判分，尤其容易受 Go 编译耗时影响。`successMedianReads` 只统计成功样本中子模型成功的 `read` 调用次数，不等于读取字节数。

例如，两位候选都跑完四道 Go 题，但一个每题有三次有效结果，另一个只有一次，两者不会在同一榜里排高低。如果只跑了三道题，组会标为 `incomplete`；缺的那一题不按零分或满分补算。
