---
'@tanstack/ai-isolate-cloudflare': patch
'@tanstack/ai-isolate-daytona': patch
'@tanstack/ai-isolate-e2b': patch
'@tanstack/ai-isolate-quickjs': patch
---

Pass an empty object to the tool when Code Mode calls it without an argument, such as `await external_getUser()`
