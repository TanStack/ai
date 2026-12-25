---
'@tanstack/ai-harness': patch
---

Streamed text no longer falls behind the model when the log store is slower than `log.bufferStreamWriteMs`. Text that streams while an append runs now goes to the store in one append. Before, each buffer interval queued its own append, so the queue grew for the whole stream.
