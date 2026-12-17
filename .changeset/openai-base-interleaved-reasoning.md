---
'@tanstack/openai-base': patch
---

Chat Completions streams now open a new `REASONING_START`/`REASONING_END` block for reasoning that arrives after text, instead of sending it under the block that already ended. This affects adapters built on `@tanstack/openai-base`, such as Vercel AI Gateway (`api: 'chat'`) and the OpenAI-compatible adapter.
