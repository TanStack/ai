---
'@tanstack/ai': minor
'@tanstack/openai-base': minor
'@tanstack/ai-openai': minor
'@tanstack/ai-lovable': minor
'@tanstack/ai-groq': minor
'@tanstack/ai-grok': minor
'@tanstack/ai-byteplus': minor
'@tanstack/ai-openrouter': minor
'@tanstack/ai-cloudflare': minor
'@tanstack/ai-vercel-gateway': minor
---

`generateTranscription()` takes a `wrapFetch` option, the same as `chat()`. It wraps the fetch of that one transcription request, so a call can send its own headers, such as an idempotency key. The transcription adapters of OpenAI, OpenAI-compatible servers, Lovable, Groq, Grok, BytePlus, OpenRouter, and Cloudflare (REST path) support it. The Vercel AI Gateway transcription adapter supports it too. `@tanstack/openai-base` exports `clientFor`, which gives the client of one call with a `wrapFetch`.
