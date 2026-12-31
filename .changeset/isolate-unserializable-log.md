---
'@tanstack/ai-isolate-cloudflare': patch
'@tanstack/ai-isolate-node': patch
---

In the Node and Cloudflare Code Mode drivers, logging a value whose `toString()` throws no longer fails the program. The log line shows `[Unserializable]`.
