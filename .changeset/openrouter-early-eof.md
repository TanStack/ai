---
'@tanstack/ai-openrouter': patch
---

Report a stream that ends without a finish reason as `RUN_ERROR`, keeping any already-delivered text. An empty stream now emits one `RUN_STARTED` and one `RUN_ERROR` instead of no events.
