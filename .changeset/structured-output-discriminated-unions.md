---
'@tanstack/openai-base': minor
---

Structured output schemas with a discriminated union (`z.discriminatedUnion()`) now stay strict, like tool inputs. The union is sent as `anyOf`, and strict-mode nulls are undone per variant before validation. Before, these schemas went out with `oneOf`, which OpenAI's strict mode rejects, so the request failed.

A record inside a discriminated union variant now stays strict too, for tool inputs and structured output. It is restored with the matching variant's map. Before, such a tool input fell back to `strict: false`.
