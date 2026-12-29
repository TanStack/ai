---
'@tanstack/ai-mcp': patch
---

The handler from `createMcpAppCallHandler` now returns `{ ok: false, error }` and calls `onError` when it cannot connect to the MCP server. Before, the handler rejected, so the widget route threw and `onError` did not run.
