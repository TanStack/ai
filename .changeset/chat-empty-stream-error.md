---
'@tanstack/openai-base': patch
'@tanstack/ai-openrouter': patch
---

Report a chat stream with no events as an error. When a server answered 200 with no stream event (LM Studio does this when the base URL has no `/v1`), the run ended with no event, and `useChat` showed no answer and no error. The adapters now emit `RUN_ERROR` with code `incomplete-stream`. This also fixes `openRouterResponsesText` for an empty stream.
