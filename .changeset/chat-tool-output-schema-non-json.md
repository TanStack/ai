---
'@tanstack/ai': patch
---

Allow tool `outputSchema` definitions that cannot be represented as JSON Schema (such as `z.custom()`) without aborting `chat()` before the model is called.
