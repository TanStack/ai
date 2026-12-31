---
'@tanstack/ai-bedrock': patch
---

A Bedrock Converse chat that stops with `malformed_tool_use` or `malformed_model_output` now ends with a `RUN_ERROR` that has the stop reason as its code. Before, it ended as a normal `stop`, so an agent loop finished with no answer, no tool call and no error.
