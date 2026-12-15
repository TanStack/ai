---
"@tanstack/openai-base": patch
---

Responses requests send `verbosity` as `text.verbosity`. A schema `text.format` is merged onto the caller's `text`, so `text.verbosity` stays when `outputSchema` is set.
