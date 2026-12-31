---
'@tanstack/ai-client': patch
---

Stop `GenerationClient` and `VideoGenerationClient` from opening `joinRun` streams or firing callbacks when mount hydration settles after `dispose()`, including stale hydrations that resolve after a StrictMode remount.
