---
'@tanstack/ai-grok': patch
---

`grok-4.7`, `grok-4.6`, and `grok-4.5` now accept `grokWebSearchTool`, `grokXSearchTool`, `grokFileSearchTool`, and `grokMCPTool` in `tools`. Before, these calls were a type error on the three models. The request was already correct.
