---
'@tanstack/ai-client': patch
---

Snapshot and revert client-tool `tool-call` parts (removing the optimistic `output` and restoring `state`) when an interrupt continuation fails without committing the answer.
