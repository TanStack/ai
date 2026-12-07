---
'@tanstack/ai-gemini': patch
---

Video understanding with `processing: "agentic"` now ends with `RUN_ERROR` when Gemini ends the interaction with a status such as `failed` or `cancelled`. The error code is the status. Before, the run ended with `RUN_FINISHED` and an empty reply. An `incomplete` (cut-off) answer now ends with `finishReason: 'length'`, not `stop`.
