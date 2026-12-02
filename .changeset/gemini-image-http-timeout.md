---
'@tanstack/ai-gemini': patch
---

`geminiImage()` now keeps `httpOptions.timeout` when the caller passes an `abortSignal`, like the text and video adapters.
