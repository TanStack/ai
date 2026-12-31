---
'@tanstack/ai-code-mode': patch
---

Fix Code Mode type stubs that showed the model `unknown` for every `$ref` in a tool schema, such as the nested types of a Python MCP server. The stubs now declare each type that a reference points to once, and use its name.
