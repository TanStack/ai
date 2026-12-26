---
'@tanstack/ai-ollama': patch
---

An Ollama chat stream whose body ends before a chunk with `done: true` now ends in `RUN_ERROR` with code `incomplete-stream`, like the Anthropic, Bedrock and Mistral adapters. The open reasoning and text are closed first. Before, the run ended with the `ollama` error "Did not receive done or success response in stream." and no code, and the text message stayed open. Every `RUN_ERROR` from an Ollama chat stream now carries the `runId` the caller passed to `chat()`, if any. Other stream errors keep their message and code, and aborted requests are unchanged.
