---
'@tanstack/ai-gemini': patch
---

When a Gemini request fails and the client error carries a status, the `RUN_ERROR` now carries it as `status`, like the other adapters. This covers chat, structured output, agentic video and the experimental Interactions adapter. Before, the status survived only inside the error message.
