---
'@tanstack/ai-gemini': patch
---

When a Gemini request fails with an HTTP error, the `RUN_ERROR` now carries the HTTP `status`, like the other adapters. This covers chat, structured output, agentic video and the experimental Interactions adapter. Before, the status survived only inside the error message.
