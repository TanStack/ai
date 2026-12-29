---
'@tanstack/openai-base': patch
---

Include `retryAfterMs`, `status`, `errorType`, and `requestId` on `RUN_ERROR` chunks emitted when `structuredOutputStream` catches a provider HTTP error in both the Chat Completions and Responses base adapters, while keeping them omitted on caller aborts.
