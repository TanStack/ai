---
'@tanstack/ai-anthropic': patch
'@tanstack/openai-base': patch
---

Anthropic tool `input_schema` keeps top-level JSON Schema keywords such as `additionalProperties`. Chat Completions rewrites a Responses-shaped `modelOptions.tool_choice` (`{ type: 'function', name }`) to `{ type: 'function', function: { name } }`.
