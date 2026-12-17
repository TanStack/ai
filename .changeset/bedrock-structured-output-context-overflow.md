---
'@tanstack/ai-bedrock': patch
---

Report `stopReason: 'model_context_window_exceeded'` in Bedrock Converse `structuredOutput` and `structuredOutputStream` as a `context_overflow` error (matching `processConverseStream` in #2078) instead of returning truncated output or reporting a clean `RUN_FINISHED`.
