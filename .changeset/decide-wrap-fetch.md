---
'@tanstack/ai': minor
'@tanstack/ai-openai': minor
'@tanstack/ai-gemini': minor
'@tanstack/ai-openrouter': minor
'@tanstack/ai-typesafe': minor
'@tanstack/ai-ollaya': minor
'@tanstack/ai-neon': minor
'@tanstack/ai-cloudflare': minor
'@tanstack/ai-vercel-gateway': minor
---

`decide()` takes a `wrapFetch` option, the same as `chat()` and `generateTranscription()`. It wraps the fetch of that one evaluate request, so a call can send its own headers, such as a trace id, or time the request. The evaluate adapters of OpenAI, Gemini, OpenRouter, TypeSafe, Ollaya, Neon, Cloudflare (REST path), and Vercel AI Gateway support it. When the adapter config has its own `fetch`, the wrapper wraps that `fetch`.
