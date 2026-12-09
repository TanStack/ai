---
'@tanstack/ai-mcp': patch
---

A spec 2025 session of `createMCPServer` now waits for the GET stream of the client before `ctx.context.requestInput` or `ctx.context.sample` sends its request. Before, a tool that asked right after the client connected lost the request, and the tool call did not end.
