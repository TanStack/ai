---
'@tanstack/ai-opencode': patch
---

Abort the OpenCode SDK SSE event subscription in `startOpencodeSession().dispose()` before calling `stream.return()`, so disposing an idle event stream settles immediately instead of hanging behind an open read.
