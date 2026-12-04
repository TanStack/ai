---
'@tanstack/ai-harness': minor
---

A question of `step.ask` in a durable tool has the `toolCallId` of the call that asks: in the session view's `questions`, in `snapshot().pendingWaits`, and in `onQuestion`. A UI can show the question with its tool call without rebuilding the question id.
