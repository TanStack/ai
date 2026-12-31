---
'@tanstack/ai-cloudflare': patch
---

`cloudflareTranscription` now returns `words` for `@cf/openai/whisper-large-v3-turbo`. That model puts the word timings inside each segment, and the adapter read them only from the top level, so `result.words` was always `undefined`.
