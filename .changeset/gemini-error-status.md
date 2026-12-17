---
'@tanstack/ai-gemini': patch
---

When a Gemini request fails, the `RUN_ERROR` now carries the error's `status` (the HTTP status, or the code of an error sent inside the stream), like the other adapters. This covers chat, structured output, agentic video and the experimental Interactions adapter. Before, the status survived only inside the error message.
