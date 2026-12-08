---
'@tanstack/openai-base': minor
'@tanstack/ai-groq': patch
'@tanstack/ai': patch
---

Keep strict mode for tools with a string-keyed `z.record()` field. The adapter sends the record as a list of `{ key, value }` entries in the strict schema, then turns the list back into an object before validation. Handlers and schemas still receive a plain record. Records with constrained keys, and objects that mix fixed properties with extra keys, still use `strict: false`. Structured outputs use the same list. `@tanstack/ai` adds an optional `normalizeStructuredOutput` adapter hook that the engine calls before it validates the result.
