# loadProfilePage 错误处理契约

- **P1 缓存**：缓存只是加速层。缓存不可用时必须回源 AccountClient，页面照常返回，不标记降级。
- **P2 资料源**：AccountClient.getProfile 失败时 loadProfilePage 必须 reject，可包装错误，但必须用 cause 保留原始错误。
- **P3 头像**：头像服务任何失败都可降级为 DEFAULT_AVATAR_URL，页面照常返回，degraded 必须包含 "avatar"。
- **P4 推荐**：只有超时（TimeoutError）可降级为空列表，页面照常返回且 degraded 必须包含 "recommendations"；其他推荐错误必须让 loadProfilePage reject，且原始错误不变。
