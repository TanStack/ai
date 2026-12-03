---
'@tanstack/ai-compaction': patch
---

Reuse the compaction checkpoint when an earlier middleware sets `providerMessages` (for example routed history), so `withCompaction` no longer summarizes the whole conversation again before every model call. The saved usage now counts the same list.
