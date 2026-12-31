---
'@tanstack/ai-memory': patch
---

Fix Redis scope-key placeholder escaping in `redis()` so a literal `"_"` `tenantId` or `userId` does not collide with an omitted dimension. Before, the unset `"_"` placeholder was passed through `escapeScopeValue`, causing both to serialize to `\_` and share the same Redis index key. On upgrade, re-index existing `\_` index sets using each record's stored `scope` (records with an omitted dimension move to `_`, while literal `"_"` scopes stay under `\_`); clearing old `\_` keys instead also removes indexes for literal `"_"` scopes.
