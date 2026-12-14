---
'@tanstack/ai-mistral': patch
---

A Mistral chat stream that ends without a `finish_reason` now ends in `RUN_ERROR` with code `incomplete-stream` instead of finishing as `stop`, like the Anthropic and Bedrock adapters for a stream that ends before its stop signal. The text that arrived and the reported usage stay on the events.
