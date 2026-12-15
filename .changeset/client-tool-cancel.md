---
'@tanstack/ai-client': patch
---

Let `cancelInterrupts()` cancel a pending batch even when a client tool ignores its abort signal. Ignore late results from cancelled tools.
