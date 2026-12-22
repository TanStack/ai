---
'@tanstack/ai': patch
'@tanstack/ai-client': patch
---

`stop()` now sets `metadata.tanstack.stopReason: 'aborted'` on the partial assistant message, so a UI or a reload from storage can tell a stopped run from a finished one.

Completed model calls keep their history even when they have no finish reason and a client tool is still running.
