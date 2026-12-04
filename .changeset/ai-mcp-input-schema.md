---
'@tanstack/ai-mcp': patch
---

`createMCPServer` runs a tool's own `inputSchema` before the tool executes, so a transform and a default apply to the input the tool receives, as they already did under `chat()`. The MCP SDK checks the JSON Schema view of the schema, which cannot carry either. An input that the schema refuses now answers as a tool error (`isError`) naming the failed paths, instead of running the tool on the raw arguments.
