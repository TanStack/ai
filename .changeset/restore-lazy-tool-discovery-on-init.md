---
'@tanstack/ai': patch
---

Restore lazy tools discovered in conversation history loaded by `init`-phase `onConfig` middleware (such as persistence middleware). Tools that middleware adds or changes stay in the tool list.
