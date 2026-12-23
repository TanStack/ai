---
'@tanstack/ai-compaction': patch
---

Release the tools and prompts of finished runs when a server shares one compaction middleware. Keep native compaction inputs scoped to each run, even when two runs share a thread ID.
