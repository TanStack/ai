---
'@tanstack/ai-anthropic': patch
---

Omit empty and whitespace-only text parts in non-empty multimodal `tool_result` content arrays, and send `""` when every part in the array is blank text. This matches the blank-text filtering already used for user and assistant messages so Anthropic requests do not carry blank nested `text` blocks.
