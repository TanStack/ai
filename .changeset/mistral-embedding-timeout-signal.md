---
'@tanstack/ai-mistral': patch
---

The Mistral embedding adapter keeps its `timeoutMs` (30 s by default) when the caller passes an `abortSignal`. Before, the signal replaced the timeout, so a request that never answered could hang.
