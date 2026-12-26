---
'@tanstack/ai-openrouter': patch
---

OpenRouter chat and structured output errors now keep the HTTP `status` from the client. For example, a rate limit gives `status: 429` and `code: "429"`. Context overflows keep `code: "context_overflow"`.
