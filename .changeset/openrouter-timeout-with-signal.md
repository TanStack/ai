---
'@tanstack/ai-openrouter': patch
---

`timeoutMs` now applies when the caller also passes an abort signal. Before, the signal turned the timeout off. The timeout also ends a streamed response that is still open. A timeout or a caller abort now stops the retries at once, with or without a caller signal. Before, a timeout was retried.
