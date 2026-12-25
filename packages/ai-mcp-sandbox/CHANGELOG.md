# @tanstack/ai-mcp-sandbox

## 0.2.1

### Patch Changes

- [#2284](https://github.com/TanStack/ai/pull/2284) [`da40d82`](https://github.com/TanStack/ai/commit/da40d821382c588c5fcc0cf05bebfcff6f7da697) - `sandboxedTool()` no longer sends raw facade error text to the MCP client. A blocked run now throws `sandboxed tool "<name>" blocked: the snippet failed` or `...: a sandbox limit was hit`, the same pattern `sandboxedChatTool()` uses. The raw message, which can carry downstream detail such as a database host name or a rejected user, stays in the audit record and on `error.cause` for host logs.

- Updated dependencies [[`7d49d2c`](https://github.com/TanStack/ai/commit/7d49d2c8d5a4e821ec9149f650007ab74577b7a8)]:
  - @tanstack/ai@1.11.0
  - @tanstack/ai-code-mode@1.2.0
  - @tanstack/ai-mcp@1.3.3

## 0.2.0

### Minor Changes

- [#2171](https://github.com/TanStack/ai/pull/2171) [`d9f7bdc`](https://github.com/TanStack/ai/commit/d9f7bdc3206c261ff55e6ee71e55009862e67d24) - New package: per-tool sandboxing for `@tanstack/ai-mcp`. `sandboxedTool()`
  returns a plain `ServerTool` that runs an untrusted, snippet-backed tool body
  inside any Code Mode `IsolateDriver`, capability-scoped per caller by a signed
  manifest (scope, injected facades, resource limits, optional Ed25519 signature).
  Drops into `createMCPServer({ tools })` alongside trusted tools. Includes a
  two-phase approval store for Tier-3 writes and a deny-by-default snippet
  importer (`importSnippet` + `tanstack-ai-sandbox-import` CLI).

- [#2220](https://github.com/TanStack/ai/pull/2220) [`de3cf8e`](https://github.com/TanStack/ai/commit/de3cf8e9cfc78280c9390b13e52eb51101f34bbd) - Add `runSandboxed()` and `sandboxedChatTool()`: run an untrusted snippet in an isolate with injected facades and hard limits, for `chat()` tools and server functions. These are the unscoped siblings of the MCP-only `sandboxedTool()` (no OAuth scope gate or manifest). Facades get the `chat({ context })` value as `ctx.context`, which is required when the context type is known. A run's `value` is typed `JsonValue | undefined`, and an abort through `signal` throws its reason. `@tanstack/ai` now exports `RuntimeContextField`.

### Patch Changes

- Updated dependencies [[`7a5d2fe`](https://github.com/TanStack/ai/commit/7a5d2fe0647b60c5502dde06f89f7928859402f9), [`53cbb4c`](https://github.com/TanStack/ai/commit/53cbb4cc4ad9772c94394cf236723795898bb993), [`f6a2e66`](https://github.com/TanStack/ai/commit/f6a2e66ca2695550ef1c10c2e5fae94c686e8b0f), [`27fcd3f`](https://github.com/TanStack/ai/commit/27fcd3f6fa0551e1fd3bbf7ab655a4d4b0b7aee7), [`7cfd902`](https://github.com/TanStack/ai/commit/7cfd90249c6c53909e8addc6e15959936bfaa3b1), [`52c3a23`](https://github.com/TanStack/ai/commit/52c3a23878e8e25fcef53c4079fef6bb5a945e8d), [`de3cf8e`](https://github.com/TanStack/ai/commit/de3cf8e9cfc78280c9390b13e52eb51101f34bbd), [`80377f6`](https://github.com/TanStack/ai/commit/80377f6634f6b86584744fa6459b19dee9a39c82)]:
  - @tanstack/ai@1.10.0
  - @tanstack/ai-code-mode@1.1.4
  - @tanstack/ai-mcp@1.3.3
