---
'@tanstack/ai-client': patch
---

With `persistence: true`, a client that loses a resume `conflict` to another tab or device now loads the outcome from the server and can send again. It does not run its client tool a second time. If the call stays pending with no active run, automatic retries stop after five attempts. Remount the chat once the call is resolved.
