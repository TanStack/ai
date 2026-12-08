---
'@tanstack/ai-mcp': minor
---

A `createMCPServer` tool now reads the `_meta` of its `tools/call` request as `ctx.context.meta`. This works over HTTP, over stdio, for an `execution: 'task'` tool, and with `createMCPClient({ server })`, whose `callTool` now takes `{ meta }`.

Add `mcpToolResult` to `@tanstack/ai-mcp/server`. A `.server()` tool with an `outputSchema` can return a whole MCP `CallToolResult` with it, with no cast. `structuredContent` must have the output type.
