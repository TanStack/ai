---
'@tanstack/ai-sandbox': patch
---

A takeover of a durable run now works with the model-call steps that `chat()` sends. Alignment skips the stored `STEP_STARTED` / `STEP_FINISHED` events, and `chat()` marks the step events of a replayed stored prefix as stored, so the log and the stream do not get them twice.
