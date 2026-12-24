---
'@tanstack/ai': patch
---

Do not close a pending tool-call batch on a stray non-`tool` message carrying a `toolCallId`.

- `TextEngine.getPendingToolCallsFromMessages`: skips non-`tool` messages with a `toolCallId` and no tool calls of their own, so waiting sibling calls stay pending instead of dropping out and triggering an extra model call.
- `transformMessagesForReplay`: keeps the current batch open across those messages so synthetic `'No result provided'` rows are not inserted before the stray row.
- An assistant message that declares its own tool calls is still a turn of its own, even when it also carries a `toolCallId`.
