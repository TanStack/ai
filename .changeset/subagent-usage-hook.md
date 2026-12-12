---
'@tanstack/ai': minor
---

Chat middleware has a new `onSubagentUsage` hook. It runs one time for each child that an agent tool call started, when that child ends, with `subagentRunId`, `name`, and the summed `usage` of the child. `onUsage` still reports the model calls of the parent only, so a cost tracker on the parent can now count the children too.
