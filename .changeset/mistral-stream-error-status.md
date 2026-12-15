---
'@tanstack/ai-mistral': patch
---

When a Mistral chat request gets a non-2xx HTTP response, the `RUN_ERROR` now carries the HTTP `status`, like the other adapters. When the response body is a JSON object or array, it also carries that body as `rawEvent`, and `errorType` when the body has a valid `type`. Before, the status and body survived only inside the error message.
