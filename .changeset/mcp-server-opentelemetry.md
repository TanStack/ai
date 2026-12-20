---
'@tanstack/ai-mcp': patch
---

`createMCPServer` takes `openTelemetry` and passes it to each SDK `McpServer` it builds. With `@modelcontextprotocol/server` 2.5 or later, `true` records a span for every MCP request and response through the global OpenTelemetry API.
