---
'@tanstack/ai': minor
'@tanstack/ai-mcp': minor
---

A tool can read the `_meta` of the request that called it as `ctx.meta`, with no context generic. A `createMCPServer` tool gets the `_meta` of its `tools/call` request there: over HTTP, over stdio, for an `execution: 'task'` tool, and with `createMCPClient({ server })`, whose `callTool` now takes `{ meta }`. `chat()` does not set it.
