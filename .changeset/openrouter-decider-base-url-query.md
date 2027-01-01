---
'@tanstack/ai-openrouter': patch
---

Parse `baseURL` with `URL` in the OpenRouter decider adapter so trailing slash
normalization and `/v1` replacement apply to `pathname` while preserving query
parameters.
