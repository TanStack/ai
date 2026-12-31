---
'@tanstack/ai-cloudflare': patch
---

`cloudflareTranscription` now accepts a data URL with parameters, such as `data:audio/webm;codecs=opus;base64,...`. Browser recordings use this form, and the adapter threw `InvalidCharacterError` before it sent the request.
