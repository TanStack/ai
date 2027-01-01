---
'@tanstack/ai-groq': patch
---

Reject invalid Groq transcription options before sending a request: a non-finite or out-of-range `temperature`, and empty, sparse, or unknown `timestamp_granularities` values (which also require `responseFormat: 'verbose_json'`).
