---
'@tanstack/ai-isolate': patch
'@tanstack/ai-isolate-cloudflare': patch
'@tanstack/ai-isolate-daytona': patch
---

Send each tool the input it had when the Code Mode program called it. Before, a program that changed one object between calls sent the last values with every call. An input that JSON cannot hold, such as a `BigInt`, now fails inside the program, so `try/catch` works. A Daytona v0 run now ends when the program ends, also when a timer is still active. Deploy your Cloudflare Worker again to get this fix.
