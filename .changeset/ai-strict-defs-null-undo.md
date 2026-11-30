---
'@tanstack/ai': patch
---

Structured output now applies the strict conversion to schemas inside `$defs` and `definitions`, and undoes it after the response. An optional field inside a definition comes back as an omitted key, not as `null`, so a `.optional()` field passes validation. This also works for recursive schemas, for example a zod 4 `next?: Node`: an optional `$ref` gets a `null` branch so the chain can end, and zod's `allOf: [{ $ref }]` form becomes a bare `$ref`, because strict mode does not support `allOf`. Fields that are really nullable keep their `null`.
