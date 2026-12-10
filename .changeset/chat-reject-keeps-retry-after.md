---
'@tanstack/ai': patch
---

`chat({ stream: false })` and `chat({ outputSchema })` keep `retryAfterMs`, `errorType`, `requestId`, `rawEvent`, and the HTTP `status` on the error they throw.
