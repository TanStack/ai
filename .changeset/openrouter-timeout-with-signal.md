---
'@tanstack/ai-openrouter': patch
---

fix(ai-openrouter): keep `timeoutMs` when the caller passes an abort signal. A timeout or a caller abort now also ends the retry backoff, and Node versions without `AbortSignal.any` work.
