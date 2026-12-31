---
'@tanstack/ai': minor
'@tanstack/ai-persistence': minor
'@tanstack/ai-sandbox-cloudflare': minor
'@tanstack/ai-sandbox': patch
'@tanstack/ai-harness': patch
---

Use the run status to narrow `RunRecord` and `RunLogRecord`. Terminal runs require `finishedAt`. Failed runs also require `error`. When a run resumes, the built-in stores clear both fields.

For chat child runs, supply `parentRunId`, `subagentRunId`, and `name` together. A session index entry with `parentToolCallId` requires `parentThreadId`. If your store extends one of these interfaces, use a type intersection instead.
