# 复盘场景（证据）

三个场景都使用 `policy = { maxAttempts: 3, baseDelayMs: 100 }`，`store.save` 和 `sleep` 都总是 resolve。表中按调用顺序列出 handler 每次调用的结果；表外不再有调用。

| 证据 ID | 任务 id | handler 第 1 次 | 第 2 次 | 第 3 次 |
| --- | --- | --- | --- | --- |
| X1 | j1 | reject `new TransientError('e1')` | reject `new TransientError('e2')` | reject `new TransientError('e3')` |
| X2 | j2 | reject `new TransientError('x1')` | reject `new Error('x2')` | — |
| X3 | j3 | reject `new TransientError('y1')` | resolve | — |
