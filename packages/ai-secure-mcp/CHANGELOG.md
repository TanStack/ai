# @tanstack/ai-secure-mcp

## 1.2.0

### Minor Changes

- [#2157](https://github.com/TanStack/ai/pull/2157) [`9c1584d`](https://github.com/TanStack/ai/commit/9c1584db1eac57ec4d7c67e0af57cfd29a6b1a6c) - Add `@tanstack/ai-secure-mcp`, a security envelope around `createMCPServer` for self-hosting an MCP server on the internet. `createSecureMcpServer` wraps your tools with hashed-token bearer auth, scopes and a per-client target allowlist, a deny-by-default egress helper a tool opts into (it is not an enforced network boundary — a tool that calls global `fetch` still reaches the network), a per-client sliding-window rate limit, a redacted append-only JSONL audit log, a pluggable tripwire notifier (`ntfyNotifier`, `webhookNotifier`, `silentNotifier`), and two-phase propose/confirm approval. A go-live preflight refuses a public Tailscale funnel while a secure default is off (unhashed token, audit off, or notifier off or silent).

### Patch Changes

- Updated dependencies [[`afed460`](https://github.com/TanStack/ai/commit/afed460573b0e9a2d3672bbe777ed5ec6c28b6fc), [`eae0c44`](https://github.com/TanStack/ai/commit/eae0c44012367b4548ec2f88845eb45be457b985), [`afed460`](https://github.com/TanStack/ai/commit/afed460573b0e9a2d3672bbe777ed5ec6c28b6fc), [`a88ee8d`](https://github.com/TanStack/ai/commit/a88ee8d963aa3693064282b2d7e19640472b484c), [`7ba3926`](https://github.com/TanStack/ai/commit/7ba3926652519bc0e1ea74e660ef7d0a0d6a37a6), [`7aacd3f`](https://github.com/TanStack/ai/commit/7aacd3fd0b24fb584d52fdf925c92faaef98ab87), [`1c55fd5`](https://github.com/TanStack/ai/commit/1c55fd51d2fcafb84f59295736bc42f6d2353868), [`2d89b06`](https://github.com/TanStack/ai/commit/2d89b062d92a3eef44406c015bf6d0ff2b47e6a4), [`a7501eb`](https://github.com/TanStack/ai/commit/a7501eb0a2223b079076bd106c257803742b0e6c), [`1c55fd5`](https://github.com/TanStack/ai/commit/1c55fd51d2fcafb84f59295736bc42f6d2353868)]:
  - @tanstack/ai@1.12.0
  - @tanstack/ai-mcp@1.3.4
