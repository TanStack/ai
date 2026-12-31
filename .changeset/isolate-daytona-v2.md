---
'@tanstack/ai-isolate-daytona': minor
---

Run Code Mode in a Daytona v2 sandbox: pass the sandbox from `daytona.v2.create()` (`@daytona/sdk` 2.20 or later) to `createDaytonaIsolateDriver()`. On a timeout or an abort, the driver also stops the code in the v2 sandbox. v0 sandboxes work as before.
