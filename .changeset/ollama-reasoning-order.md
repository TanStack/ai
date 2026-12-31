---
'@tanstack/ai-ollama': patch
---

`ollamaText` now sends the thinking in a chunk before the text or tool calls in the same chunk. Ollama can put the end of the thinking and the start of the answer in one chunk. Before, that thinking came after the answer, or under a reasoning message that had already ended.
