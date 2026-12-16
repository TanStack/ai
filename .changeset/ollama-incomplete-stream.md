---
'@tanstack/ai-ollama': patch
---

An Ollama chat stream that ends without a chunk with `done: true` now ends in `RUN_ERROR` with code `incomplete-stream`, like the Anthropic, Bedrock and Mistral adapters. Before, the run stopped with no `RUN_FINISHED` or `RUN_ERROR` and left the text message open. The text that arrived stays on the events. An aborted request is not reported.
