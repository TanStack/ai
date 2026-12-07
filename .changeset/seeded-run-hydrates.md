---
'@tanstack/ai-client': patch
---

A `ChatClient` with `persistence: true` and an `initialResumeSnapshot` that names an in-flight run now loads the thread from the server on `attach()` before it rejoins the run. Before, the rejoin ran first and the thread never loaded, so the next send posted the whole thread instead of only the new turn. The client also starts as loading with the seeded run id, so the first render shows the run and `stop()` can cancel it before `attach()`.
