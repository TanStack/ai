---
'@tanstack/ai': patch
---

Restore lazy tools discovered in conversation history loaded by `init`-phase `onConfig` middleware (such as persistence middleware), while preserving middleware-added, transformed, and removed tools.
