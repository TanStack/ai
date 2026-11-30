---
'@tanstack/openai-base': patch
---

Apply the strict structured-output conversion to schemas inside `$defs` and `definitions`. Recursive schemas (for example from zod 4) previously reached the API with optional properties missing from `required`, which OpenAI and Azure OpenAI reject.

An optional property that is only a `$ref`, or zod 4's `allOf: [{ $ref }]` form of it, now becomes `anyOf: [{ $ref }, { type: 'null' }]`, so recursive schemas such as `next?: Node` can end. Strict mode does not support `allOf`.
