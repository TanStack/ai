---
'@tanstack/ai-gemini': patch
---

In Vertex AI and Gemini Enterprise mode, Interactions requests now keep `httpOptions.timeout` when the caller passes an abort signal. This covers `geminiImage()`, Omni video jobs and their status polls, and the Interactions text adapters. With an API key, a timeout with an abort signal is again retried and reported as a timeout, not as an abort.
