---
'@tanstack/openai-base': patch
---

Keep string `format` fields inside JSON Schema `default`, `examples`, `const`, and `enum` values. A property named one of those words, including under draft-04 `dependencies`, is still a schema, so an unsupported schema `format` such as `uri` is still removed.
