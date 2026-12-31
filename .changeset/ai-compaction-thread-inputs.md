---
'@tanstack/ai-compaction': patch
---

Stop `withCompaction` from keeping the tools and system prompts of every thread in memory. When two runs of one thread overlap, native compaction after the turn now uses the inputs of its own run.
