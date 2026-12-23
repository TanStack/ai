---
'@tanstack/ai': patch
---

Fix `chat({ outputSchema })` for an optional union or literal. Structured output makes every field required, but these fields got no null option, so a strict model had to invent a value, or its null failed validation. They now accept null, and the null is dropped from the result like for other optional fields.
