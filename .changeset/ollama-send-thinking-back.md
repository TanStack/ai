---
'@tanstack/ai-ollama': patch
---

Send the thinking of an assistant message back to Ollama in its `thinking` field. Before, a thinking model lost its reasoning after each tool call. Thinking from another model goes out as text.
