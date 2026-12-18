---
'@tanstack/ai-ollama': patch
---

Send a `url` image source with a base64 `data:` URL as its base64 bytes. Ollama does not fetch URLs and rejected both kinds with `illegal base64 data`. A remote URL now throws a clear error before the request.
