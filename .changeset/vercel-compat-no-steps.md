---
'@tanstack/ai-vercel-compat': minor
---

`fromUIMessageStream` no longer turns AI SDK `start-step` / `finish-step` parts into `STEP_STARTED` / `STEP_FINISHED` events. One AI SDK message spans all its steps, and `StreamProcessor` starts a new message after `STEP_FINISHED`.
