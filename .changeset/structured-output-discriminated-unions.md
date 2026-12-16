---
'@tanstack/openai-base': minor
---

Structured output schemas with a discriminated union (`z.discriminatedUnion()`) now stay strict, like tool inputs. The union is sent as `anyOf`, and strict-mode nulls are undone per variant before validation. Before, these schemas fell back to `strict: false`.
