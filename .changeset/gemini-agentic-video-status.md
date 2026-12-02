---
'@tanstack/ai-gemini': patch
---

The agentic video path (Interactions API) now emits `RUN_ERROR` when the interaction status is `failed` or `cancelled`, instead of closing the run as a successful `stop`.
