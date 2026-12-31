# @tanstack/ai-vercel-compat

## 0.2.0

### Minor Changes

- [#2514](https://github.com/TanStack/ai/pull/2514) [`f8160b5`](https://github.com/TanStack/ai/commit/f8160b5b7c4dd448c6298bdc193fa2df5b3a5563) - `fromUIMessageStream` no longer turns AI SDK `start-step` / `finish-step` parts into `STEP_STARTED` / `STEP_FINISHED` events. One AI SDK message spans all its steps, and `StreamProcessor` starts a new message after `STEP_FINISHED`.

### Patch Changes

- [#2522](https://github.com/TanStack/ai/pull/2522) [`0f69074`](https://github.com/TanStack/ai/commit/0f69074a50275719745b8dd2b8f76ce167c13368) - Report a provider stream with the AI SDK finish reason `interrupted` as a run error so clients can distinguish incomplete output from a completed reply.

- [#2647](https://github.com/TanStack/ai/pull/2647) [`97800bb`](https://github.com/TanStack/ai/commit/97800bb0cb951b8674f4d40279ac68d200be7211) - Require `fast-json-patch` 3.2.0 or newer. Versions before 3.1.3 are affected by [GHSA-72xp-j247-m856](https://github.com/Starcounter-Jack/JSON-Patch/security/advisories/GHSA-72xp-j247-m856).

- Updated dependencies [[`527cf12`](https://github.com/TanStack/ai/commit/527cf128cc953e85c1adfb954dd02035a4372ac0), [`9e45996`](https://github.com/TanStack/ai/commit/9e459966b4883ea00ab063931bd0d28f6b240952), [`d738bad`](https://github.com/TanStack/ai/commit/d738bad33a3084867be715268a53154cf6033c8f), [`234ef1c`](https://github.com/TanStack/ai/commit/234ef1c0d910665cd96f48bdb511b0b200bbc6c7), [`fae68f7`](https://github.com/TanStack/ai/commit/fae68f7b5cb85eb400606f87301a802d4642efc6), [`66cf777`](https://github.com/TanStack/ai/commit/66cf7776e496fb437bcf1b11c69bcae5ae6f3ded), [`bbbda9a`](https://github.com/TanStack/ai/commit/bbbda9a1913739be829a2e9fb24b5afcd0e6b1e8), [`7802a97`](https://github.com/TanStack/ai/commit/7802a97e34381209c32d4eb8fc021893c9db3a5f), [`539a292`](https://github.com/TanStack/ai/commit/539a292cd452f8329c1179f45e7990abfecbfd3a), [`4f2ed1c`](https://github.com/TanStack/ai/commit/4f2ed1c6153db2ca3b3b148662633a05169dc7de), [`0bddbb3`](https://github.com/TanStack/ai/commit/0bddbb3747e24731812c0c0e006d1592abdff65a), [`f8160b5`](https://github.com/TanStack/ai/commit/f8160b5b7c4dd448c6298bdc193fa2df5b3a5563), [`76c4f52`](https://github.com/TanStack/ai/commit/76c4f524a8ebf20cf6833a69098ccfc18753eef7), [`6a18e9e`](https://github.com/TanStack/ai/commit/6a18e9e32c46b7be43b7fe92e2f56a5378990930), [`acc2a0b`](https://github.com/TanStack/ai/commit/acc2a0b441b7361e1f386d0d918a769d0fb8ddfa), [`97800bb`](https://github.com/TanStack/ai/commit/97800bb0cb951b8674f4d40279ac68d200be7211), [`58a8848`](https://github.com/TanStack/ai/commit/58a8848d61b92dd5bf09f77b6d40435a825837ad), [`b9302a1`](https://github.com/TanStack/ai/commit/b9302a1c2f8b3c06304e5def1a5e87b3964b5d3e), [`da2b8cd`](https://github.com/TanStack/ai/commit/da2b8cd3c1a3b88dd7fc8ab7cf69f03a44c64130), [`da2b8cd`](https://github.com/TanStack/ai/commit/da2b8cd3c1a3b88dd7fc8ab7cf69f03a44c64130), [`a109380`](https://github.com/TanStack/ai/commit/a109380f16ba62453112b683e9de39a043cdc198), [`56293f8`](https://github.com/TanStack/ai/commit/56293f8563ab8ef54eaaef30c9a196a1fb7b52d2), [`0f69074`](https://github.com/TanStack/ai/commit/0f69074a50275719745b8dd2b8f76ce167c13368), [`a285a33`](https://github.com/TanStack/ai/commit/a285a33a57c34294a6e0ff40f4abd86a4db654c8), [`d1d6881`](https://github.com/TanStack/ai/commit/d1d6881b7be20f078aa7c0af4a68dfdb0095fa94), [`892ab57`](https://github.com/TanStack/ai/commit/892ab57f87120ac5ebbcb281abe8d772c0297f7c), [`392c8ac`](https://github.com/TanStack/ai/commit/392c8ac908c79e0c4c6ebb2b0fd877ae7cbde632), [`c6f5cec`](https://github.com/TanStack/ai/commit/c6f5cecbc931e1c3e1a0ab49ae9dfcbc91596c4b), [`6d1d821`](https://github.com/TanStack/ai/commit/6d1d821701cd4aa0321490f0aae987c5f19661a4), [`28a5f1f`](https://github.com/TanStack/ai/commit/28a5f1ff95ed02f26f035b3ee843604f24574a4f), [`bbcfb12`](https://github.com/TanStack/ai/commit/bbcfb12f1ef3b3b1bf9cae2240c849106604dcf2)]:
  - @tanstack/ai@1.17.0
  - @tanstack/ai-client@1.7.0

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
