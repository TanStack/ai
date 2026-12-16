---
'@tanstack/ai-ollama': patch
---

An Ollama chat stream whose body ends before a chunk with `done: true` now ends in `RUN_ERROR` with code `incomplete-stream`, like the Anthropic, Bedrock and Mistral adapters. The open reasoning and text are closed first. Before, the run ended with the `ollama` error "Did not receive done or success response in stream." and no code, and the text message stayed open. Other stream errors and aborted requests are unchanged.
