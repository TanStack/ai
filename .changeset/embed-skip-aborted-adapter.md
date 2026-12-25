---
'@tanstack/ai': patch
---

If the signal is already aborted, `embed()` does not call the adapter. If the signal aborts while startup middleware runs, `embed()` does not call the adapter. The promise still rejects with that reason. Middleware still gets one `onAbort`.
