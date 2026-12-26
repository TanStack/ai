---
'@tanstack/ai-devtools-core': minor
'@tanstack/ai-event-client': minor
'@tanstack/ai-mcp': minor
'@tanstack/ai': minor
'@tanstack/ai-client': patch
---

The devtools have a new **MCP** tab. For a `chat({ mcp })` run, it shows each MCP server with its name and version, its tools, and the reason when tool discovery fails.

- `@tanstack/ai`: in development, `chat({ mcp })` sends its servers to the devtools as an `mcp:state` CUSTOM chunk. It sends the chunk only when `NODE_ENV` is `development`. The chunk never has the headers or the env of a transport.
- `@tanstack/ai-client`: passes the chunk to the devtools. `onCustomEvent` does not get it.
- `@tanstack/ai-event-client`: new `mcp:snapshot` event, with the types `MCPSnapshotEvent`, `MCPServerSnapshot`, and `MCPToolSnapshot`.
- `@tanstack/ai-mcp`: `MCPClient` has `serverInfo`, the name and version that the server sends when the client connects.
