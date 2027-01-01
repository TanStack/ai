---
'@tanstack/ai': patch
---

Preserve the cancellation reason and call `onAbort` once when embedding middleware cancels the request and then throws in `onStart`.
