---
'@tanstack/ai-openrouter': patch
---

`openRouterText` now reports a Chat Completions refusal (`delta.refusal`) as a `RUN_ERROR` with code `refusal` and the refusal text, like `openaiCompatibleText`. Before, the run ended with no text and `finishReason: 'stop'`, and structured output failed with a missing or empty result. A stream that fails after the refusal still reports the refusal.
