---
'@tanstack/ai-openrouter': patch
---

`openRouterText` and `openRouterResponsesText` no longer throw "oneOf is not supported" for a `z.discriminatedUnion` in `outputSchema` or in a Responses tool input. The union is sent as `anyOf` of strict variants, like the OpenAI adapters, and the nulls added for optional fields inside a variant are dropped before validation.
