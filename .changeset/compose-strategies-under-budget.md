---
'@tanstack/ai-compaction': patch
---

When the estimate is under `maxTokens`, `composeStrategies` still runs until a strategy changes the list.
