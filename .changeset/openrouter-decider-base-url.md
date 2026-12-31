---
'@tanstack/ai-openrouter': patch
---

`openRouterDecider` / `createOpenRouterDecider` now honor a configured `baseURL`: the decisions request goes to the `alpha/decisions` path under that base instead of always hitting `https://openrouter.ai`, so the decider can run behind the same proxy or gateway as the other OpenRouter adapters.
