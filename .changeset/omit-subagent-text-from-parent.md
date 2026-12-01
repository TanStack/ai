---
"@tanstack/ai": patch
---

`chat({ stream: false }).text` and `streamToText` leave out child text. A `TEXT_MESSAGE_CONTENT` chunk with `subagentRunId` stays in `chunks` and is not joined into `text`.
