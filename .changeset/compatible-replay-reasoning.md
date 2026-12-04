---
'@tanstack/ai-openai': minor
---

`openaiCompatible` and `openaiCompatibleText` take a new option, `replayReasoningAs`. Set it to a field name such as `'reasoning_content'`, and each assistant message goes back to the provider with its thinking text on that field. Models that think and call tools need their thinking on the step after the tool call, and DeepSeek rejects the request without it. Without the option, nothing changes: the thinking is not sent. Chat Completions only.
