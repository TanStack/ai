---
'@tanstack/ai-compaction': patch
---

Fix `clearToolResults` when `keepRecentToolResults` is `0` (or negative) so it clears all tool results instead of returning `null`.
