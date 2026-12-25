---
'@tanstack/ai-ollama': patch
---

Send a `url` image source with a base64 `data:` URL as its base64 bytes. Ollama does not fetch URLs and rejected both kinds with `illegal base64 data`. A remote URL now throws a clear error before the request. Image sources are now decoded and passed to the Ollama SDK as bytes, so an image value that happens to name a local file is no longer read from disk by the Node SDK.
