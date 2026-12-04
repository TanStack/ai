---
'@tanstack/ai': patch
---

`chat({ stream: false }).text` and `streamToText` no longer include the text of a subagent that a tool call started. That text stays in `chunks`, on events that have `subagentRunId`. The text of a subagent that the router picked is still in `text`.
