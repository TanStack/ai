---
"@tanstack/ai-mcp": major
---

Check short-lived, single-use OAuth state in the MCP redirect helper. Add atomic `consumePending` to redirect token stores. If you pass `code` directly, pass callback `state` with it. If a redirect is in progress during the upgrade, start it again.
