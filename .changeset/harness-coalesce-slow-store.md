---
'@tanstack/ai-harness': patch
---

Coalesce streamed log events while a slow log store append is in flight instead of queuing a separate append on every `bufferStreamWriteMs` tick.
