---
'@tanstack/ai-isolate-cloudflare': patch
'@tanstack/ai-isolate-daytona': patch
'@tanstack/ai-isolate-e2b': patch
'@tanstack/ai-isolate-node': patch
---

Print an error that a Code Mode program logs as `Error: message`, not as `{}`. In the Node and Cloudflare drivers, `console.log()` of a circular object no longer fails the program.
