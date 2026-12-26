---
'@tanstack/ai-client': patch
---

With `persistence: true`, a client that loses a resume `conflict` to another tab or device now loads the outcome from the server and can send again. It does not run its client tool a second time.
