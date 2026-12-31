---
'@tanstack/ai-compaction': patch
---

Ignore a saved usage count whose `tokens` value is not finite and non-negative, so a corrupt stored count falls back to estimating instead of silently disabling compaction.
