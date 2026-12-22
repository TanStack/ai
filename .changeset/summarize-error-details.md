---
'@tanstack/ai': patch
---

Keep the HTTP status and retry details when `summarize()` rejects. The error now has `status`, `retryAfterMs`, `errorType`, `requestId`, and `rawEvent` when the provider sent them, like the error from `chat({ stream: false })`.
