---
'@tanstack/ai-compaction': patch
---

Reuse the compaction checkpoint when an earlier middleware sets `providerMessages` (for example routed history), so `withCompaction` no longer summarizes the whole conversation again before every model call. This also applies to a durable run whose list is provider-only, because that run cannot write a log record and uses the checkpoint instead.
