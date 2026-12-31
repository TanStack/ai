---
'@tanstack/ai-memory': patch
---

Fix Redis scope-key placeholder escaping in `redis()` so a literal `"_"` `tenantId` or `userId` does not collide with an omitted dimension. Before, the unset `"_"` placeholder was passed through `escapeScopeValue`, causing both to serialize to `\_` and share the same Redis index key.
