---
'@tanstack/openai-base': minor
'@tanstack/ai-groq': patch
---

Keep strict mode for tools with a string-keyed `z.record()` field. The adapter sends the record as a list of `{ key, value }` entries in the strict schema, then turns the list back into an object before validation. Handlers and schemas still receive a plain record. Records with constrained keys, and objects that mix fixed properties with extra keys, still use `strict: false`.
