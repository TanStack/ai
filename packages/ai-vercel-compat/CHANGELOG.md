# @tanstack/ai-vercel-compat

## 0.1.1

### Patch Changes

- [#2475](https://github.com/TanStack/ai/pull/2475) [`03410d9`](https://github.com/TanStack/ai/commit/03410d94e4235e9f02f001561fbf6f14d62a7054) - Preserve `providerMetadata` sent on `reasoning-start` and `reasoning-delta` chunks in `fromUIMessageStream` so reasoning signatures round-trip on multi-turn replay.

- Updated dependencies [[`c5a31eb`](https://github.com/TanStack/ai/commit/c5a31eb62f51c368fdc9d609f49dbf97c20f26a5), [`05fec74`](https://github.com/TanStack/ai/commit/05fec744453ae6f34c94206a2e856f0d78701138), [`a74a234`](https://github.com/TanStack/ai/commit/a74a2340c52511d6281855548615f8dae121003d), [`aab2fd5`](https://github.com/TanStack/ai/commit/aab2fd5b9e1cf6902857a9de1b46eb41c09b22d6), [`687aabc`](https://github.com/TanStack/ai/commit/687aabc24e30c579713f13cdb178db95428e5667), [`7b7dc89`](https://github.com/TanStack/ai/commit/7b7dc892865191c21f3b80a1e5b404ba2addb987), [`f0dc520`](https://github.com/TanStack/ai/commit/f0dc520ae93bf012227911fb8e0954643d8a767c), [`72430e0`](https://github.com/TanStack/ai/commit/72430e01b8ab7cfe1fdb0de2610fbba87d69ef1e), [`1482dd6`](https://github.com/TanStack/ai/commit/1482dd63cb7c4ffb239f8c1a16272ee6e8072e67), [`b8ddd1c`](https://github.com/TanStack/ai/commit/b8ddd1ca462f82502c6288fed6bc211cf558d271), [`f27a6aa`](https://github.com/TanStack/ai/commit/f27a6aa1c61ded102549fc0544aa7871ec62dc53), [`b835085`](https://github.com/TanStack/ai/commit/b8350856d7961f311ff0f1a43c6f7d4fe457663e), [`3945afb`](https://github.com/TanStack/ai/commit/3945afb323664ba6676d8a022eda15b8280c0c47), [`780ec8e`](https://github.com/TanStack/ai/commit/780ec8e53b37a8d9215f2b93fefaba06cfea0b98), [`07d1db3`](https://github.com/TanStack/ai/commit/07d1db332b04e271e04364874f5cb36a705f0418), [`19912ac`](https://github.com/TanStack/ai/commit/19912aca1df5006c0c12afcd2d32fb3af9ff3502), [`ab9f96c`](https://github.com/TanStack/ai/commit/ab9f96cd90fae45c73e7de369284f7a233530ee3), [`5e45218`](https://github.com/TanStack/ai/commit/5e4521811d21c4a02d982d7ce57dac7788859092), [`1601fcd`](https://github.com/TanStack/ai/commit/1601fcd6a8e1bd7fcc0ea98b448852f2c645dae4), [`a1738c3`](https://github.com/TanStack/ai/commit/a1738c305b388446ecc72450bf23a1871085ad11), [`179b6da`](https://github.com/TanStack/ai/commit/179b6dabe8c92371405c292de648585d89fb2dfb), [`d808481`](https://github.com/TanStack/ai/commit/d808481896f7fc5e5dfc2bceaaf26328bfe9292e), [`a555ae8`](https://github.com/TanStack/ai/commit/a555ae87c5b9aa80bee92520f7f452a4da0b9bee), [`40f3c67`](https://github.com/TanStack/ai/commit/40f3c6711133a30fe55bbd265075c12624584085), [`a244a07`](https://github.com/TanStack/ai/commit/a244a0763c606a3bcf2be31bcecbf08222a7fb1f), [`8b40380`](https://github.com/TanStack/ai/commit/8b40380cbfc709d94587e2594dbab5cfacd4ca26)]:
  - @tanstack/ai@1.15.0
  - @tanstack/ai-client@1.6.0

## 0.1.0

### Minor Changes

- [#1893](https://github.com/TanStack/ai/pull/1893) [`56d9f96`](https://github.com/TanStack/ai/commit/56d9f960bae57357cfe0b8e231a9523dc9016c9f) - TanStack `useChat` gets more from an AI SDK route through `fromChatTransport`:
  - Client tools go to the route in the request body. Read them on the route with `clientToolsFromAISDKBody(body, serverTools)`, so the route needs no copy.
  - With `outputSchema`, an `Output.object` answer is a typed `structured-output` part with partial objects.
  - A dropped stream reconnects with the backoff of the TanStack HTTP connections. Set it with the `reconnect` option.
  - The connection reads `threadId`, `tools` and `outputSchema` from `useChat`. Do not pass them to `fromChatTransport`.

  `@tanstack/ai-client` exports `createReconnectTracker` and its `ReconnectTracker` type. A connection now gets the chat config of the run as `runContext.config`, and `joinRun` gets it as its third argument (`ChatRunConfig`: `threadId`, `tools`, `outputSchema`). `ChatClient` takes an `outputSchema` option, and each chat hook passes its `outputSchema` to it.

- [#1893](https://github.com/TanStack/ai/pull/1893) [`56d9f96`](https://github.com/TanStack/ai/commit/56d9f960bae57357cfe0b8e231a9523dc9016c9f) - Add `@tanstack/ai-vercel-compat`, a stop gap for porting an app from the Vercel AI SDK one side at a time. It connects TanStack AI to the AI SDK UI message stream.
  - Serve AI SDK `useChat` from `chat()` with `chatParamsFromAISDKRequest` and `toUIMessageStreamResponse`. `toUIMessageStream` gives the plain stream, to merge or pipe yourself. Use `toResumableUIMessageStreamResponse` and `resumeUIMessageStreamResponse` for `useChat({ resume: true })`.
  - Or keep a plain `chat()` route and convert in the browser: pass `toChatTransport(fetchServerSentEvents('/api/chat'))` as the AI SDK `useChat` transport.
  - Point TanStack `useChat` at an AI SDK route with `fromChatTransport(new DefaultChatTransport({ api }))`.

  Text, reasoning with its signature, tool calls and results, client tools, tool approvals, activity and stream resume cross in both directions. Subagents and shared state go from a TanStack server to an AI SDK client only.

### Patch Changes

- Updated dependencies [[`56d9f96`](https://github.com/TanStack/ai/commit/56d9f960bae57357cfe0b8e231a9523dc9016c9f)]:
  - @tanstack/ai-client@1.2.1
