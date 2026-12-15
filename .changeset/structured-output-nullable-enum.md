---
'@tanstack/ai': patch
---

List `null` in the enum of an optional enum field when structured output makes it nullable. The conversion added `"null"` to the field's `type` but not to its `enum`, so a schema with `z.enum([...]).optional()` went out as `type: ['string', 'null']` with an enum of strings only. Anthropic answers such a request with a 400 ("Enum value 'added' does not match declared type ['string','null']"). `@tanstack/openai-base` already lists `null`, so OpenAI requests did not change.
