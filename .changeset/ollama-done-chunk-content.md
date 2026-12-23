---
'@tanstack/ai-ollama': patch
---

Keep the text and reasoning that arrive on the final `done: true` chunk of an Ollama chat stream. Ollama flushes what its tool-call and think-tag parsers still hold back on that chunk, and the adapter dropped it, so a reply could lose its tail (or all of it, when it looked like the start of a tool call). The chunk now goes through the same handling as the others before the run finishes.
