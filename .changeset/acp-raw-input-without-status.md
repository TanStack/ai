---
'@tanstack/ai-acp': patch
---

Send the tool call arguments from a `tool_call_update` that carries `rawInput` with `pending` or no status at all, not only with `in_progress`. ACP updates include only the fields that changed, so such updates were dropped and the call was closed without its input.
