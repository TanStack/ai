---
'@tanstack/ai-client': patch
---

`fetchJson` now uses `cancelUrl`. `ChatClient.stop()` posts `{ runId, threadId }` to it, so your server can stop the run.
