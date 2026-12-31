---
'@tanstack/ai-client': patch
---

Invalidate in-flight async interrupt validations in `InterruptManager.hydrate()` and `InterruptManager.reset()` so settled validations from a superseded or reset batch cannot mutate state or throw.
