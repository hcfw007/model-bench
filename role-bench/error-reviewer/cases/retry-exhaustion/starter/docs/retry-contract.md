# runJob 重试契约

- 每调用一次 handler 计一次 attempt。
- handler resolve：保存 `{status:'succeeded', attempts, lastError:null}`，runJob resolve。
- handler 以 TransientError reject 且 attempts 未达 maxAttempts：保存 `{status:'retrying', attempts, lastError:<本次错误 message>}`，退避后重试。
- 放弃：第 maxAttempts 次仍失败，或任一次以非 TransientError reject。此时保存 `{status:'dead', attempts, lastError:<最后一次 handler 错误的 message>}`，然后 runJob 以 JobFailedError reject，其 cause 为最后一次 handler 错误。
- 'retrying' 只表示还会再试；放弃后的任务不得停留在 'retrying'，否则调度器会认为它仍在处理中。
