---
'@tanstack/ai-ollama': patch
---

Fix `ollamaSummarize(model, { host })` and `createOllamaSummarize(model, undefined, { host })` ignoring the `host` option and calling `OLLAMA_HOST` or localhost instead. A host passed as the second argument of `createOllamaSummarize` still comes first.
