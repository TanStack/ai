---
'@tanstack/ai-harness': patch
---

The records that a host reads after the snapshot when it opens a log now count toward `log.saveSnapshotAfter.bytes`. Before, the count started at zero on each open. A log opened often for short sessions never got a new snapshot, so each open read more and more records.
