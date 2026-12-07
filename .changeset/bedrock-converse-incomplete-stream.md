---
'@tanstack/ai-bedrock': patch
---

A Bedrock Converse stream that ends without `messageStop` now ends the run with `RUN_ERROR` and code `incomplete-stream`. Before, the run finished with `stop`, and a tool call whose input was cut off was closed with the partial input. This applies to chat and to structured output. The text that arrived stays available. An aborted request is not reported.
