---
'@tanstack/ai-client': patch
---

Stop a disposed `ChatClient` from starting another request. Late client-tool results, interrupt resolutions, and sends or reloads after `dispose()` no longer trigger a continuation, and disposal still does not cancel durable server runs.
