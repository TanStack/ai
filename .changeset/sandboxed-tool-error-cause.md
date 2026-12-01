---
'@tanstack/ai-mcp-sandbox': patch
---

`sandboxedTool()` no longer sends raw facade error text to the MCP client. A blocked run now throws `sandboxed tool "<name>" blocked: the snippet failed` or `...: a sandbox limit was hit`, the same pattern `sandboxedChatTool()` uses. The raw message, which can carry downstream detail such as a database host name or a rejected user, stays in the audit record and on `error.cause` for host logs.
