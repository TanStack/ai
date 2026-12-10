---
'@tanstack/ai-anthropic': patch
---

Send an `outputSchema` with a union of objects in a form Anthropic accepts. A `oneOf` (how Zod writes `z.discriminatedUnion`) now goes out as `anyOf`, and every object gets `additionalProperties: false`, including union branches and `$defs` entries. Before, Anthropic answered such a request with a 400.
