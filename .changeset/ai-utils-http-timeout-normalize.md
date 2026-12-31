---
'@tanstack/ai-utils': patch
---

Normalize the HTTP client timeout: a `NaN`, zero, negative, or infinite `timeout` (client or per-request) now falls back to the client/default timeout instead of aborting every attempt at once, and a finite timeout above the timer limit is capped at `2 ** 31 - 1` ms.
