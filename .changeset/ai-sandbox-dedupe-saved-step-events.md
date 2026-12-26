---
'@tanstack/ai-sandbox': patch
---

Avoid emitting or storing duplicate `STEP_STARTED` and `STEP_FINISHED` events when a takeover attaches right after the first host saved a step event and before the next adapter chunk.
