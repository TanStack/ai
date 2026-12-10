---
'@tanstack/ai-openrouter': patch
---

Strict structured output and Responses function tools convert object schemas inside `$defs` and `definitions`. Optional fields there become required and nullable, and an optional `$ref` (including zod's `allOf: [{ $ref }]` form) gets a null alternative so a recursive schema can end. Tool arguments drop only those synthesized nulls.
