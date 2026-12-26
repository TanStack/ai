---
'@tanstack/ai-gemini': patch
---

`geminiText` now closes the HTTP request when the consumer stops reading a stream early, also without an `abortController`. Before, the request stayed open and Gemini kept generating, and billing, the rest of the reply.
