---
'@tanstack/ai': patch
---

`toolCacheMiddleware` no longer stores the result of a tool call that was skipped. Before, a cache hit started the `ttl` again, so an entry that was read often never expired. The result of a `skip` from another middleware or a guard was also served to later calls. `onAfterToolCall` now gets `skipped: true` for these calls.
