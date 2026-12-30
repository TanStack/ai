---
'@tanstack/ai-openrouter': patch
---

`openRouterText` and `openRouterResponsesText` no longer throw "oneOf is not supported" for a `z.discriminatedUnion` inside `outputSchema` or a Responses tool input. The union is sent as `anyOf` of strict variants, like the OpenAI adapters, and the nulls added for optional fields inside a variant are dropped before validation. A discriminated union still throws at the root of the schema, or when a variant is a `$ref`. Inside a nullable list or object, a union that can't be converted is still sent unchanged. An optional `enum` in a Responses tool input can now also be null, so the model can leave it out, except inside a tuple, a record or a union of several object shapes, where the null could not be removed again. A definition (`$defs`) gets the null unless one of those uses it.
