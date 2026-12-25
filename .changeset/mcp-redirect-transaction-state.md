---
'@tanstack/ai-mcp': minor
---

Check short-lived, single-use OAuth state in the MCP redirect helper.

To upgrade a redirect token store:

- Add `consumePending` to your `McpTokenStore`, or to the `createUserMcpTokenStore` backend. It must atomically delete the record whose `state` matches, and return `true` only if it deleted a record.
- Implement the methods that load and save pending records. They are now required.
- Save and return every pending field, including the new `state` and `expiresAt`.
- Do not rely on `clearPending` or `deletePending` for cleanup. The helper no longer calls them.

A failed callback no longer deletes tokens that are already saved. A new authorization no longer reuses an expired pending record.

If you pass `code` directly to `finishMCPOAuthRedirect`, also pass the callback `state`. If a redirect is in progress during the upgrade, start it again.
