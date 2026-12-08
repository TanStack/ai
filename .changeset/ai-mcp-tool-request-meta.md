---
'@tanstack/ai': minor
'@tanstack/ai-mcp': minor
---

A tool can read the `_meta` of the request that called it as `ctx.meta`, with no context generic. A `createMCPServer` tool gets the `_meta` of its `tools/call` request there: over HTTP, over stdio, for an `execution: 'task'` tool, and with `createMCPClient({ server })`, whose `callTool` now takes `{ meta }`. `chat()` does not set it.

Add `mcpToolResult` to `@tanstack/ai-mcp/server`. A `.server()` tool with an `outputSchema` can return a whole MCP `CallToolResult` with it, with no cast. `structuredContent` must have the output type.
