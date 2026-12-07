---
'@tanstack/ai-durable-stream': minor
---

`durableStream` now takes `{ runId, offset? }` in place of a `Request`, the same as `memoryStream`. Use it where there is no request, for example in a run reaper or a server function: `durableStream({ runId }, options)`.
