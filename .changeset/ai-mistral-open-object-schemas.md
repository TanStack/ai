---
'@tanstack/ai-mistral': patch
---

Fix tool inputs that lost the keys of an open object, such as `z.array(z.record(z.string(), z.string()))` or `z.looseObject()`. The adapter told Mistral that these objects accept no extra keys. It now sends the schema unchanged with `strict: false`. A list of records or a nullable record in `outputSchema` is fixed too.
