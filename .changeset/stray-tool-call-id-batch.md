---
'@tanstack/ai': patch
---

Do not close a pending tool-call batch on a stray non-`tool` message carrying a `toolCallId`.

- `TextEngine.getPendingToolCallsFromMessages`: skips non-`tool` messages with a `toolCallId` so waiting sibling calls stay pending instead of dropping out and triggering an extra model call.
- `transformMessagesForReplay`: keeps the current batch open across stray non-`tool` messages with a `toolCallId` so synthetic `'No result provided'` rows are not inserted before the stray row.
