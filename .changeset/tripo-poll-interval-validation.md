---
'@tanstack/ai-tripo': patch
---

Reject a `pollInterval` in `checkTripoRig()` that is NaN, negative, infinite, or over 2147483647 before any request. `setTimeout` clamps those values to about 1 ms, so the status wait became a busy poll loop against the Tripo API instead of the interval the caller asked for.
