---
'@tanstack/ai-memory': patch
---

The Redis memory adapter now verifies each loaded record's stored scope against the requested scope before recalling it, so a stale index entry cannot surface another tenant's or user's record. The stale entry is removed from that index and the record is left in place for its own scope.
