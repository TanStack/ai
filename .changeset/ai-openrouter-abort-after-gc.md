---
'@tanstack/ai-openrouter': patch
---

Keep the abort signal and `timeoutMs` working when garbage is collected during a request. Before, Node could lose both, and a request to a server that does not answer hung.
