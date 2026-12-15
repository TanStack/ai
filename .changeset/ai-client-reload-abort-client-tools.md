---
'@tanstack/ai-client': patch
---

Abort in-flight client tools and bump `continuationGeneration` in `ChatClient.reload()` so pre-reload tool executions cannot leak results or trigger stale continuations.
