---
'@tanstack/ai': patch
---

Defer default partial JSON parsing of streamed tool-call arguments in `StreamProcessor` until `parsedArguments` is read, avoiding quadratic re-parsing across `TOOL_CALL_ARGS` deltas while preserving eager timing for custom `jsonParser` instances.
