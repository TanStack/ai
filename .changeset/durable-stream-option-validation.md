---
'@tanstack/ai-durable-stream': patch
---

Reject `reconnect.maxReadFailures`, `reconnect.delayMs`, and `operationTimeoutMs` values in `durableStream()` that would silently unbound the read-retry loop or its timers. A `NaN` or infinite `maxReadFailures` never satisfies the retry-cap comparison, so a failing read retried forever; `setTimeout` clamps a `NaN`, negative, infinite, or over-2147483647 delay/timeout to about 1 ms, turning the retry delay into a busy loop and the operation timeout into an immediate abort. Invalid values now throw at construction, like `producerEpoch` already did.
