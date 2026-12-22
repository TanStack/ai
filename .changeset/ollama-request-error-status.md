---
'@tanstack/ai-ollama': patch
---

When an Ollama chat or structured output request gets a non-2xx HTTP response, the error now carries the HTTP `status`. Before, a missing model (404) and a bad key (401) differed only in the message text.
