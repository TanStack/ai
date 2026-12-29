---
'@tanstack/ai-mcp': minor
---

Add `registeredClient` to `createMCPClientWithOAuthRedirect` and `finishMCPOAuthRedirect`. Use it for an authorization server that does not let apps register a client. The client belongs to one `issuer`: with another authorization server, the helper throws and does not send the secret.
