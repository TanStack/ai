---
'@tanstack/ai-generative-ui': patch
---

Keep private artifacts with their owner. `read` and `list` no longer return another owner's private artifact, and `revise` no longer replaces that owner.
