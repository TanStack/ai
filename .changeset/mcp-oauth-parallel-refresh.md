---
'@tanstack/ai-mcp': patch
---

Keep the OAuth sign-in when parallel MCP calls refresh a rotated token. A client from `createMCPClientWithOAuthRedirect`, `finishMCPOAuthRedirect`, or `mcpConnector` now sends one refresh for its parallel calls. The redirect helper no longer calls `tokenStore.clear()` when the server refuses a token: it returns a redirect, and the new sign-in replaces the saved tokens. So `tokenStore.load()` can return tokens that need a new sign-in.
