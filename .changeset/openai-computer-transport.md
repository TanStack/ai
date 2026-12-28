---
'@tanstack/ai-openai': minor
'@tanstack/openai-base': patch
---

Send screenshots to the Decisions API with `modelOptions.images` in `decide()`. On Node.js, use `openaiResponsesSocket` from `@tanstack/ai-openai/responses-socket` with the optional `ws` peer to reuse one connection across computer tasks. The connection accepts computer calls and function calls such as navigation and accessibility.

Keep computer call IDs valid when switching models in the same Responses conversation.
