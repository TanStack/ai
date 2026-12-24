---
'@tanstack/ai-mcp': minor
---

`createMCPServer` takes `openTelemetry` and passes it to each SDK `McpServer` it builds. With `@modelcontextprotocol/server` 2.5 or later, `true` records one span for each MCP request and each notification, except `notifications/message`, and the `mcp.server.operation.duration` metric. If the app registers a propagator, outgoing messages include trace context in `params._meta`.
