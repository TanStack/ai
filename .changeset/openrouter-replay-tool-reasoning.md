---
'@tanstack/ai': patch
'@tanstack/ai-openrouter': patch
'@tanstack/ai-vercel-compat': patch
---

Preserve OpenRouter Chat Completions reasoning when tool results go back to the same model. The reasoning is stored on the assistant message at `metadata.tanstack.openRouterReasoning`.
