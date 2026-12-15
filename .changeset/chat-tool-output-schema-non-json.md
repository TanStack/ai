---
'@tanstack/ai': patch
---

`chat()` no longer throws before the model call when a server tool has an `outputSchema` that JSON Schema cannot describe, such as `z.custom()`. `chat()` still checks the tool result against the schema. A client tool `outputSchema` must still convert to JSON Schema.
