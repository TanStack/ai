---
'@tanstack/ai': patch
---

Fix `chat({ outputSchema })` for an optional union or literal. Structured output makes every field required, but these fields got no null option, so a strict model had to invent a value, or its null failed validation. They now accept null, and the null is dropped from the result like for other optional fields. An optional union that still has open or optional parts, such as an optional `z.discriminatedUnion`, reaches the adapter outside `required`, and the strict adapters add the null. The nulls of left-out fields are now also dropped inside a `.nullable()` reference, at every level of a recursive root schema, and inside a named schema made from another named schema, such as `User.meta({ id: 'Owner' })`.
