---
'@tanstack/ai-client': patch
---

`RealtimeClient` and `useRealtimeChat` now send `null` as the result of a client tool that returns nothing. Before, the result had no output, so the provider got an incomplete tool result.
