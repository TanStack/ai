---
'@tanstack/ai-openrouter': patch
---

Preserve OpenRouter Chat Completions reasoning when tool results go back to the same model. The adapter keeps the reasoning in the metadata of the tool call.
