---
'@tanstack/ai-harness': minor
---

`cancel({ operationId: wait.runId })` now stops a turn waiting for approval or a client tool. It keeps finished results and cancels the remaining calls without calling the model again. `view.cancel()` includes client tool results that the view has yet to send.
