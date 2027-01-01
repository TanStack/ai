---
'@tanstack/ai': patch
---

Reject a `pollInterval` in `generate3dModel()` (`wait` and `stream` modes) that is NaN, negative, infinite, or over 2147483647 before any job is created. `setTimeout` clamps those values to about 1 ms, so the status poll became a busy loop against the provider instead of the interval the caller asked for.
