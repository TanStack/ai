---
'@tanstack/ai-mcp': patch
'@tanstack/ai': patch
---

`createHarnessMcpServer`: `tool_<name>` now answers with the output of the tool, not the state of its turn. A tool that throws answers with `isError` and its error text. `tool_<name>` also keeps the `metadata` (annotations) and the `outputSchema` of its tool. `@tanstack/ai` exports `parseToolOutput`.
