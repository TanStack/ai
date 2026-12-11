---
'@tanstack/ai-harness': patch
---

Hold a non-interrupt `RUN_FINISHED` until turn continuation checks finish, and emit it as a `finishReason: 'tool_calls'` hand-off when a late-join steer, handoff, or `beforeFinish` hook continues the turn on the same `runId`.
