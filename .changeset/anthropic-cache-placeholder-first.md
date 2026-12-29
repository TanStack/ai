---
'@tanstack/ai-anthropic': patch
---

Harden the automatic prompt cache markers for a tool list that starts with the deferred placeholder. No tool gets a marker, and the marker goes to a system block instead. `chat()` does not build such a list today, so requests do not change.
