# 事故当次运行的下游行为（证据）

调用：`syncTenants(client, ['t1', 't2', 't3', 't4', 't5'])`

| 证据 ID | 租户 | pullChanges | pushChanges |
| --- | --- | --- | --- |
| E1 | t1 | resolve，3 条变更 | resolve |
| E2 | t2 | reject `new Error('t2 pull timeout')` | 未调用 |
| E3 | t3 | resolve，2 条变更 | resolve |
| E4 | t4 | resolve，4 条变更 | reject `new Error('t4 push conflict')` |
| E5 | t5 | reject `new Error('t5 pull 503')` | 未调用 |

各次调用的完成先后与本题无关。
