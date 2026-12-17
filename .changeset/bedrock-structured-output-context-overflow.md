---
'@tanstack/ai-bedrock': patch
'@tanstack/ai-anthropic': patch
---

Report `model_context_window_exceeded` in Bedrock Converse `structuredOutput` / `structuredOutputStream` and Anthropic `structuredOutput` as a `context_overflow` error instead of returning truncated output or reporting a clean `RUN_FINISHED`.
