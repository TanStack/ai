---
'@tanstack/ai-ollama': patch
---

Close the Ollama request when the consumer stops reading a chat stream early. The `ollama` SDK does not cancel the response body when iteration ends, and the adapter only aborted the stream for an injected client with a caller signal. In every other case, including the default `ollamaText()` and `createOllamaChat()` with no abort controller, the request stayed open after the loop exited.
