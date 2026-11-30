# 故障注入场景（证据）

每个场景单独调用一次 `loadProfilePage(deps, 'u1')`。表中未列出的调用都正常 resolve（缓存未命中时 get resolve null，资料源返回资料，头像返回 URL，推荐返回列表）。

| 证据 ID | 注入的故障 |
| --- | --- |
| Y1 | cache.get reject `new Error('ECONNREFUSED')` |
| Y2 | cache.get resolve null；accounts.getProfile reject `new Error('account 500')` |
| Y3 | cache.get resolve null；avatars.urlFor reject `new Error('avatar 404')`；recommendations.forUser reject `new TimeoutError('deadline')` |
| Y4 | cache.get resolve null；recommendations.forUser reject `new Error('reco schema mismatch')` |
