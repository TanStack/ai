# @tanstack/ai-octane

## 1.6.0

### Minor Changes

- [#2728](https://github.com/TanStack/ai/pull/2728) [`d1d6881`](https://github.com/TanStack/ai/commit/d1d6881b7be20f078aa7c0af4a68dfdb0095fa94) - Add `SmoothStrategy`. Pass it as `streamProcessor.chunkStrategy` to show streamed text word by word, line by line, or in the segments of an `Intl.Segmenter`, at an even pace. Only the text on screen waits: tool calls, persistence, and follow-up requests use the full text at once.

  A custom `ChunkStrategy` can do the same with the new optional `createScheduler`.

### Patch Changes

- Updated dependencies [[`527cf12`](https://github.com/TanStack/ai/commit/527cf128cc953e85c1adfb954dd02035a4372ac0), [`9e45996`](https://github.com/TanStack/ai/commit/9e459966b4883ea00ab063931bd0d28f6b240952), [`d738bad`](https://github.com/TanStack/ai/commit/d738bad33a3084867be715268a53154cf6033c8f), [`234ef1c`](https://github.com/TanStack/ai/commit/234ef1c0d910665cd96f48bdb511b0b200bbc6c7), [`fae68f7`](https://github.com/TanStack/ai/commit/fae68f7b5cb85eb400606f87301a802d4642efc6), [`66cf777`](https://github.com/TanStack/ai/commit/66cf7776e496fb437bcf1b11c69bcae5ae6f3ded), [`bbbda9a`](https://github.com/TanStack/ai/commit/bbbda9a1913739be829a2e9fb24b5afcd0e6b1e8), [`7802a97`](https://github.com/TanStack/ai/commit/7802a97e34381209c32d4eb8fc021893c9db3a5f), [`539a292`](https://github.com/TanStack/ai/commit/539a292cd452f8329c1179f45e7990abfecbfd3a), [`4f2ed1c`](https://github.com/TanStack/ai/commit/4f2ed1c6153db2ca3b3b148662633a05169dc7de), [`0bddbb3`](https://github.com/TanStack/ai/commit/0bddbb3747e24731812c0c0e006d1592abdff65a), [`f8160b5`](https://github.com/TanStack/ai/commit/f8160b5b7c4dd448c6298bdc193fa2df5b3a5563), [`76c4f52`](https://github.com/TanStack/ai/commit/76c4f524a8ebf20cf6833a69098ccfc18753eef7), [`6a18e9e`](https://github.com/TanStack/ai/commit/6a18e9e32c46b7be43b7fe92e2f56a5378990930), [`acc2a0b`](https://github.com/TanStack/ai/commit/acc2a0b441b7361e1f386d0d918a769d0fb8ddfa), [`97800bb`](https://github.com/TanStack/ai/commit/97800bb0cb951b8674f4d40279ac68d200be7211), [`58a8848`](https://github.com/TanStack/ai/commit/58a8848d61b92dd5bf09f77b6d40435a825837ad), [`b9302a1`](https://github.com/TanStack/ai/commit/b9302a1c2f8b3c06304e5def1a5e87b3964b5d3e), [`da2b8cd`](https://github.com/TanStack/ai/commit/da2b8cd3c1a3b88dd7fc8ab7cf69f03a44c64130), [`da2b8cd`](https://github.com/TanStack/ai/commit/da2b8cd3c1a3b88dd7fc8ab7cf69f03a44c64130), [`a109380`](https://github.com/TanStack/ai/commit/a109380f16ba62453112b683e9de39a043cdc198), [`56293f8`](https://github.com/TanStack/ai/commit/56293f8563ab8ef54eaaef30c9a196a1fb7b52d2), [`0f69074`](https://github.com/TanStack/ai/commit/0f69074a50275719745b8dd2b8f76ce167c13368), [`a285a33`](https://github.com/TanStack/ai/commit/a285a33a57c34294a6e0ff40f4abd86a4db654c8), [`d1d6881`](https://github.com/TanStack/ai/commit/d1d6881b7be20f078aa7c0af4a68dfdb0095fa94), [`892ab57`](https://github.com/TanStack/ai/commit/892ab57f87120ac5ebbcb281abe8d772c0297f7c), [`392c8ac`](https://github.com/TanStack/ai/commit/392c8ac908c79e0c4c6ebb2b0fd877ae7cbde632), [`c6f5cec`](https://github.com/TanStack/ai/commit/c6f5cecbc931e1c3e1a0ab49ae9dfcbc91596c4b), [`6d1d821`](https://github.com/TanStack/ai/commit/6d1d821701cd4aa0321490f0aae987c5f19661a4), [`28a5f1f`](https://github.com/TanStack/ai/commit/28a5f1ff95ed02f26f035b3ee843604f24574a4f), [`bbcfb12`](https://github.com/TanStack/ai/commit/bbcfb12f1ef3b3b1bf9cae2240c849106604dcf2)]:
  - @tanstack/ai@1.17.0
  - @tanstack/ai-client@1.7.0

## 1.5.0

### Minor Changes

- [#2474](https://github.com/TanStack/ai/pull/2474) [`a1738c3`](https://github.com/TanStack/ai/commit/a1738c305b388446ecc72450bf23a1871085ad11) - Expose `hasPendingInterrupts` on chat interrupt state and framework bindings so you can disable Send while a client tool or approval is pending.

### Patch Changes

- Updated dependencies [[`c5a31eb`](https://github.com/TanStack/ai/commit/c5a31eb62f51c368fdc9d609f49dbf97c20f26a5), [`05fec74`](https://github.com/TanStack/ai/commit/05fec744453ae6f34c94206a2e856f0d78701138), [`a74a234`](https://github.com/TanStack/ai/commit/a74a2340c52511d6281855548615f8dae121003d), [`aab2fd5`](https://github.com/TanStack/ai/commit/aab2fd5b9e1cf6902857a9de1b46eb41c09b22d6), [`687aabc`](https://github.com/TanStack/ai/commit/687aabc24e30c579713f13cdb178db95428e5667), [`7b7dc89`](https://github.com/TanStack/ai/commit/7b7dc892865191c21f3b80a1e5b404ba2addb987), [`f0dc520`](https://github.com/TanStack/ai/commit/f0dc520ae93bf012227911fb8e0954643d8a767c), [`72430e0`](https://github.com/TanStack/ai/commit/72430e01b8ab7cfe1fdb0de2610fbba87d69ef1e), [`1482dd6`](https://github.com/TanStack/ai/commit/1482dd63cb7c4ffb239f8c1a16272ee6e8072e67), [`b8ddd1c`](https://github.com/TanStack/ai/commit/b8ddd1ca462f82502c6288fed6bc211cf558d271), [`f27a6aa`](https://github.com/TanStack/ai/commit/f27a6aa1c61ded102549fc0544aa7871ec62dc53), [`b835085`](https://github.com/TanStack/ai/commit/b8350856d7961f311ff0f1a43c6f7d4fe457663e), [`3945afb`](https://github.com/TanStack/ai/commit/3945afb323664ba6676d8a022eda15b8280c0c47), [`780ec8e`](https://github.com/TanStack/ai/commit/780ec8e53b37a8d9215f2b93fefaba06cfea0b98), [`07d1db3`](https://github.com/TanStack/ai/commit/07d1db332b04e271e04364874f5cb36a705f0418), [`19912ac`](https://github.com/TanStack/ai/commit/19912aca1df5006c0c12afcd2d32fb3af9ff3502), [`ab9f96c`](https://github.com/TanStack/ai/commit/ab9f96cd90fae45c73e7de369284f7a233530ee3), [`5e45218`](https://github.com/TanStack/ai/commit/5e4521811d21c4a02d982d7ce57dac7788859092), [`1601fcd`](https://github.com/TanStack/ai/commit/1601fcd6a8e1bd7fcc0ea98b448852f2c645dae4), [`a1738c3`](https://github.com/TanStack/ai/commit/a1738c305b388446ecc72450bf23a1871085ad11), [`179b6da`](https://github.com/TanStack/ai/commit/179b6dabe8c92371405c292de648585d89fb2dfb), [`d808481`](https://github.com/TanStack/ai/commit/d808481896f7fc5e5dfc2bceaaf26328bfe9292e), [`a555ae8`](https://github.com/TanStack/ai/commit/a555ae87c5b9aa80bee92520f7f452a4da0b9bee), [`40f3c67`](https://github.com/TanStack/ai/commit/40f3c6711133a30fe55bbd265075c12624584085), [`a244a07`](https://github.com/TanStack/ai/commit/a244a0763c606a3bcf2be31bcecbf08222a7fb1f), [`8b40380`](https://github.com/TanStack/ai/commit/8b40380cbfc709d94587e2594dbab5cfacd4ca26)]:
  - @tanstack/ai@1.15.0
  - @tanstack/ai-client@1.6.0

## 1.4.0

### Minor Changes

- [#2258](https://github.com/TanStack/ai/pull/2258) [`518dee9`](https://github.com/TanStack/ai/commit/518dee986e84e1869008c67f9e4841832777c062) - Export `StreamHttpError` from `@tanstack/ai-client` and re-export it from the framework packages. The fetch and XHR chat transports throw this class when the response status is not 2xx. It has `status`, and `retryAfterMs` when the response has a valid `Retry-After` header. Import it to check the status with `instanceof` in `onError` instead of parsing the error message.

- [#2239](https://github.com/TanStack/ai/pull/2239) [`7ba3926`](https://github.com/TanStack/ai/commit/7ba3926652519bc0e1ea74e660ef7d0a0d6a37a6) - Add OpenAI GPT-Live voice (`gpt-live-1` and `gpt-live-1.1`). On the server, `openaiLiveSession()` creates the session. In the browser, `openaiLive()` connects over WebRTC.

  GPT-Live has no browser token, so this release adds a relay path:
  - `realtimeSession()` in `@tanstack/ai` takes the WebRTC offer from the browser, gives it to a `RealtimeSessionAdapter`, and returns the answer.
  - `RealtimeRelayAdapter` (`kind: 'relay'`) is a browser adapter that connects through your server.
  - `RealtimeClient`, `useRealtimeChat`, and `createRealtimeChat` take `createSession` in place of `getToken` for a relay adapter.

  The options type is now a union of the token form and the relay form. If you read the type of `getToken` from it (for example `UseRealtimeChatOptions['getToken']`), the type now includes `undefined`.

  `RealtimeClient.updateSession()` now sends `providerOptions` to the connection. Before, the client kept `providerOptions` but did not send them.

  Realtime adapters now get `RealtimeConnectOptions` (`abortSignal`, `autoCapture`) in `connect()`. With `autoCapture: false`, `openaiRealtime()` and `openaiLive()` open the microphone on the first `startAudioCapture()`, not on connect.

  `RealtimeClient` sends a tool result only to the connection that asked for it. After a reconnect, a result from the old session is dropped.

  `createSession` receives the connect `AbortSignal` as its second argument. Pass it to the session request so a cancelled connect does not open a provider session.

  A delegated response that fails, or ends before it is complete, reports an error. The client does not continue that turn.

### Patch Changes

- Updated dependencies [[`afed460`](https://github.com/TanStack/ai/commit/afed460573b0e9a2d3672bbe777ed5ec6c28b6fc), [`afed460`](https://github.com/TanStack/ai/commit/afed460573b0e9a2d3672bbe777ed5ec6c28b6fc), [`518dee9`](https://github.com/TanStack/ai/commit/518dee986e84e1869008c67f9e4841832777c062), [`a88ee8d`](https://github.com/TanStack/ai/commit/a88ee8d963aa3693064282b2d7e19640472b484c), [`7ba3926`](https://github.com/TanStack/ai/commit/7ba3926652519bc0e1ea74e660ef7d0a0d6a37a6), [`7aacd3f`](https://github.com/TanStack/ai/commit/7aacd3fd0b24fb584d52fdf925c92faaef98ab87), [`1c55fd5`](https://github.com/TanStack/ai/commit/1c55fd51d2fcafb84f59295736bc42f6d2353868), [`2d89b06`](https://github.com/TanStack/ai/commit/2d89b062d92a3eef44406c015bf6d0ff2b47e6a4), [`ad3553c`](https://github.com/TanStack/ai/commit/ad3553cda1be7df55d8eadb22781e43d8d4b78d9), [`a7501eb`](https://github.com/TanStack/ai/commit/a7501eb0a2223b079076bd106c257803742b0e6c), [`1c55fd5`](https://github.com/TanStack/ai/commit/1c55fd51d2fcafb84f59295736bc42f6d2353868)]:
  - @tanstack/ai@1.12.0
  - @tanstack/ai-client@1.5.0

## 1.3.0

### Minor Changes

- [#2238](https://github.com/TanStack/ai/pull/2238) [`80377f6`](https://github.com/TanStack/ai/commit/80377f6634f6b86584744fa6459b19dee9a39c82) - Add typed activities that stay after a reload. An activity is a row in `messages` that the UI shows, for example a progress card or an approval prompt.
  - `defineActivityType({ activityType, contentSchema })` in `@tanstack/ai` defines an activity type. A server tool sends a row with `context?.emitActivity?.(definition, id, content)`. A middleware sends a row with `ctx.emitActivity(definition, id, content)`. The schema checks the content, and a bad value throws a `TypeError`. Each call sends one `ACTIVITY_SNAPSHOT` that replaces the row with that `id`.
  - `ChatMiddlewareContext` has a new required field, `emitActivity`. A middleware context that you build by hand, for example in a test, needs it.
  - The rows and `CUSTOM` events that a middleware sends in `onFinish` or `onAbort` now go out before the last `RUN_FINISHED`. As a result, `onFinish` runs before that chunk. A consumer that stops at the last `RUN_FINISHED` of a completed run gets `onFinish`, not `onAbort`.
  - `useChat`, `createChat`, `injectChat`, and `ChatClient` take an `activities` array. The array types the activity parts of `messages`. A check such as `part.activityType === 'sandbox.status'` narrows the content of a built-in type or of a type in the array. For another type, use `definition.is(part)`.
  - `createChatUI` and `createChatHook` take an `activitiesComponents` map, keyed by activity type. Each component gets typed `ActivityProps`. A type with no entry uses `partsComponents.activity`. The message component (`MessageProps`) and `ChatUIMessages` also give typed activity parts. `selectChatUI` and `selectMessageUI` take these typed messages with no cast, and the selection keeps their activity types.
  - `withPersistence` saves the activities each time that an activity changes during a run. As a result, a reload during the run shows the rows. A row that a middleware sends in `setup` is saved at once, so a reload during a sandbox boot shows the `starting` row. Before the run starts, each save first loads the stored rows and the stored messages, and puts the new rows after them. This is two more store reads. As a result, a reload shows each row after the user message of its run. A run that fails or stops before it starts keeps its rows. A regenerate removes the rows of the turn that it replaces, and keeps the rows that the new run saved before it started. A turn that ends with a tool call is not a regenerate when the client sends that tool call again under its own message id, so its rows stay. A failed save logs a warning, and the run continues. Before the run starts, a failed load skips the save. A failed load in `onConfig` stops the run, because a save without the stored rows would delete them.
  - `withSandbox` sends a `sandbox.status` row with the status `starting`, then `ready` (with `sandboxId` and `resumed`). If the start throws or the user stops the run, the status is `failed`. On an attach to a durable run, `withSandbox` sends no row.
  - When an action waits for a decision, the Claude Code, OpenCode, and ACP adapters deny the action for this run. Then they send a `sandbox.approval` row with the status `pending`. The next run sets the status to `granted` or `denied`. One decision covers one action: for Claude Code, the same command, or the same tool for other actions. For OpenCode, it is the same permission type and title. For ACP, it is the same kind, title, and files. `chat()` does not send an adapter `ACTIVITY_DELTA` that changes no row, so each decision reaches the client and the store once. `@tanstack/ai-sandbox` exports the builders `buildApprovalActivity` and `approvalDecisionActivities`.
  - `ChatClient` and every binding (`useChat`, `createChat`, `injectChat`) have `respondToSandboxApproval(approvalId, granted)`. It sets the pending `sandbox.approval` row to `granted` or `denied`, then starts the next run. The SSE and HTTP stream requests carry the decided rows. That run has no new user message, so the Claude Code, OpenCode, and ACP adapters send the agent the text "The user answered your approval requests. Continue the task." `@tanstack/ai-sandbox` exports this step as `withApprovalContinuation(messages, approvals)`. `chat()` reads the decided rows from the request and from the saved rows, and gives the decisions to the adapter in `approvals`.
  - A tool that runs through the sandbox tool bridge gets `context?.emitActivity` with the Claude Code, Codex, OpenCode, Grok Build, and ACP adapters.
  - Fix: `ChatSandboxCoordinator` from `@tanstack/ai-sandbox-cloudflare/agent` did not give the tool bridge `emitCustomEvent`. As a result, the `CUSTOM` events of a bridged tool did not get to the run stream. It now gives the bridge `emitCustomEvent` and `emitActivity`.
  - The harness keeps the activities in its session log. The session snapshot has them in `activities`. The session view has them in `state.activities`, live and after a reload. `SessionViewState` has a new required field, `activities`, so a view state that you build by hand needs it. The snapshot version is now `7`. An older snapshot still loads, with no activities. A durable compaction (`withCompaction({ durable: true })`) and the `/compact` command keep only the newest `sandbox.status` row of the session. A plugin does the same with `ctx.session.replaceTranscript(messages, { compaction: true })`. A view that is open keeps the old rows. A new view, for example after a reload, shows the change.

  Deprecated: the `CUSTOM` events `sandbox.starting`, `sandbox.created`, `sandbox.resumed`, and `approval-requested`. TanStack AI still sends them, so a handler for them still works. Read the `sandbox.status` and `sandbox.approval` rows instead. A later breaking release removes these events.

### Patch Changes

- Updated dependencies [[`7a5d2fe`](https://github.com/TanStack/ai/commit/7a5d2fe0647b60c5502dde06f89f7928859402f9), [`53cbb4c`](https://github.com/TanStack/ai/commit/53cbb4cc4ad9772c94394cf236723795898bb993), [`f6a2e66`](https://github.com/TanStack/ai/commit/f6a2e66ca2695550ef1c10c2e5fae94c686e8b0f), [`27fcd3f`](https://github.com/TanStack/ai/commit/27fcd3f6fa0551e1fd3bbf7ab655a4d4b0b7aee7), [`7cfd902`](https://github.com/TanStack/ai/commit/7cfd90249c6c53909e8addc6e15959936bfaa3b1), [`52c3a23`](https://github.com/TanStack/ai/commit/52c3a23878e8e25fcef53c4079fef6bb5a945e8d), [`c831a68`](https://github.com/TanStack/ai/commit/c831a683c80026330c94f399023737fe059c6a95), [`de3cf8e`](https://github.com/TanStack/ai/commit/de3cf8e9cfc78280c9390b13e52eb51101f34bbd), [`80377f6`](https://github.com/TanStack/ai/commit/80377f6634f6b86584744fa6459b19dee9a39c82)]:
  - @tanstack/ai@1.10.0
  - @tanstack/ai-client@1.4.0

## 1.2.0

### Minor Changes

- [#2217](https://github.com/TanStack/ai/pull/2217) [`a686f36`](https://github.com/TanStack/ai/commit/a686f360090bec30263ec194742b11333b4d9621) - Rename the experimental 3D model and motion APIs. Every name now writes `3d` in lower case, and the motion functions have a `3d` prefix. The options and results do not change. Update your imports and calls.
  - `generate3DModel()` is now `generate3dModel()`. `get3DModelJobStatus()` and `create3DModelOptions()` change the same way. In an agent, `ctx.generate3DModel` is now `ctx.generate3dModel`.
  - `generateMotion()` is now `generate3dMotion()`. `getMotionJobStatus()`, `cancelMotionJob()` and `createMotionOptions()` are now `get3dMotionJobStatus()`, `cancel3dMotionJob()` and `create3dMotionOptions()`.
  - The types `Model3D*` are now `Model3d*`, for example `Model3dResult` and `Model3dAdapter`. `Model3DGenerateInput` in `@tanstack/ai-client` is now `Model3dGenerateInput`.
  - The adapters `fal3DModel()`, `meshy3DModel()`, `falMotion()`, `meshyMotion()` and `uthanaMotion()` are now `fal3dModel()`, `meshy3dModel()`, `fal3dMotion()`, `meshy3dMotion()` and `uthana3dMotion()`.
  - The hooks `useGenerate3DModel`, `createGenerate3DModel` and `injectGenerate3DModel` are now `useGenerate3dModel`, `createGenerate3dModel` and `injectGenerate3dModel`.
  - A custom adapter renames its methods: `create3DModelJob`, `get3DModelStatus`, `get3DModel` and `cancel3DModelJob` take `3d`, and `createMotionJob`, `getMotionStatus`, `getMotion` and `cancelMotionJob` become `create3dMotionJob`, `get3dMotionStatus`, `get3dMotion` and `cancel3dMotionJob`.
  - The motion types `Motion*` are now `Motion3d*`, for example `Motion3dAdapter`, `BaseMotion3dAdapter`, `Motion3dGenerationResult` and `FalMotion3dAdapter`.
  - The motion adapter `kind` is now `'motion3d'`. Pass `'motion3d'` to `generationParamsFromRequest()`.
  - The motion events are now `motion3d:*`, for example `motion3d:status` and `motion3d:request:started`. `MOTION_EVENTS` is now `MOTION3D_EVENTS`.

### Patch Changes

- Updated dependencies [[`89574b1`](https://github.com/TanStack/ai/commit/89574b16fdbb82c689da7ac07ed2843c7a633b20), [`92e8799`](https://github.com/TanStack/ai/commit/92e8799d48bb80106234df5d700674f318c56bef), [`e5bb4d5`](https://github.com/TanStack/ai/commit/e5bb4d5e666663664321ea2d3c6cf06176c3d942), [`f25954a`](https://github.com/TanStack/ai/commit/f25954a2867ceacaad11c0a5995ba742e2201934), [`3c7320b`](https://github.com/TanStack/ai/commit/3c7320bbd6a490c0b4c9556dad25df17be8e36d6), [`a686f36`](https://github.com/TanStack/ai/commit/a686f360090bec30263ec194742b11333b4d9621), [`c695ada`](https://github.com/TanStack/ai/commit/c695ada5091e7022bf13b235220645ceb65d43b0)]:
  - @tanstack/ai-client@1.3.0
  - @tanstack/ai@1.9.0

## 1.1.1

### Patch Changes

- [#1893](https://github.com/TanStack/ai/pull/1893) [`56d9f96`](https://github.com/TanStack/ai/commit/56d9f960bae57357cfe0b8e231a9523dc9016c9f) - TanStack `useChat` gets more from an AI SDK route through `fromChatTransport`:
  - Client tools go to the route in the request body. Read them on the route with `clientToolsFromAISDKBody(body, serverTools)`, so the route needs no copy.
  - With `outputSchema`, an `Output.object` answer is a typed `structured-output` part with partial objects.
  - A dropped stream reconnects with the backoff of the TanStack HTTP connections. Set it with the `reconnect` option.
  - The connection reads `threadId`, `tools` and `outputSchema` from `useChat`. Do not pass them to `fromChatTransport`.

  `@tanstack/ai-client` exports `createReconnectTracker` and its `ReconnectTracker` type. A connection now gets the chat config of the run as `runContext.config`, and `joinRun` gets it as its third argument (`ChatRunConfig`: `threadId`, `tools`, `outputSchema`). `ChatClient` takes an `outputSchema` option, and each chat hook passes its `outputSchema` to it.

- Updated dependencies [[`56d9f96`](https://github.com/TanStack/ai/commit/56d9f960bae57357cfe0b8e231a9523dc9016c9f)]:
  - @tanstack/ai-client@1.2.1

## 1.1.0

### Minor Changes

- [#2186](https://github.com/TanStack/ai/pull/2186) [`1aa7227`](https://github.com/TanStack/ai/commit/1aa722707deca4d567efafe0830471222d558b62) - Add the experimental `generate3DModel()` activity. It turns text, images, or an existing mesh into a 3D model file, and returns the main model URL plus every mesh and texture file. A media prompt can now carry a `model3d` part, so a step such as retexture can take the mesh of an earlier step. `fal3DModel()` in `@tanstack/ai-fal` runs the fal 3D endpoints, and `useGenerate3DModel` (`injectGenerate3DModel` in Angular, `createGenerate3DModel` in Svelte and Remix) streams the job to the UI.

### Patch Changes

- Updated dependencies [[`1aa7227`](https://github.com/TanStack/ai/commit/1aa722707deca4d567efafe0830471222d558b62), [`0a84ac2`](https://github.com/TanStack/ai/commit/0a84ac22cbd29ac49997091713ca9da81bb3e553), [`4288b7a`](https://github.com/TanStack/ai/commit/4288b7aaa80e085df899e2bebb597a9f85d6fb71)]:
  - @tanstack/ai@1.7.0
  - @tanstack/ai-client@1.2.0

## 1.0.0

### Major Changes

- [#1840](https://github.com/TanStack/ai/pull/1840) [`f1b3f65`](https://github.com/TanStack/ai/commit/f1b3f65a59fb75116bd52abbb162cab8c763d10e) - TanStack AI 1.0.0. This release removes every API that was deprecated in 0.x. Read the upgrade guide before you upgrade: https://tanstack.com/ai/latest/docs/migration/v1
  - Removed all `@deprecated` exports, options, fields, and type aliases. Each one has a replacement that already shipped in 0.x.
  - Removed `addToolApprovalResponse()` from `ChatClient` and every chat hook. Resolve the bound `tool-approval` interrupt with `resolveInterrupt` instead. The devtools event `tools:approval:responded` is also removed.
  - Removed the old wire formats: the CUSTOM `approval-requested` and `tool-input-available` events, the `[DONE]` SSE line, the `data` copy of `forwardedProps`, pre-binding interrupt descriptors and their `approval_required` and `client_tool_input` reasons, and the STEP events that adapters sent next to `REASONING_*` events. Use a 1.0 client with a 1.0 server.
  - Removed the `toolName` alias from `TOOL_CALL_START` chunks. Read `toolCallName` instead.
  - `threadId` is now required on `useChat` and every other chat hook, `ChatClient`, the generation hooks and clients, `chat()`, `summarize()`, the generation functions, `codeModeWithSnippets()`, `selectRelevantSnippets()`, `CompactionContext`, and `SummarizeInput`. TanStack AI no longer makes a thread id for you. Pass a stable id for each conversation. `createChatHook` factory options no longer take `threadId`: pass it on each hook call. Octane generation hooks take `threadId` instead of `id`. `@tanstack/ai-sandbox` removes `resolveDurableThreadId` and `DurableThreadIdRequiredError`.
  - The published `@tanstack/ai-octane/ui` types are now strict. `UI.Messages`, `UI.Message`, `UI.Part`, and `UI.Interrupts` type their render children. `ToolProps` types `part.input` and `part.output` for the named tool. `toolsComponents` and `interruptsComponents` are required when the chat options declare tools or named interrupts. Code that relied on the old loose types can fail to compile.
  - A connection adapter's `connect()` and `send()` need the run context (with `threadId`) as their fourth argument. `ChatClient` and the generation clients pass it.
  - `@tanstack/ai-sandbox`: `createToolBridgeCore()`, `startHostToolBridge()`, a `ToolBridgeProvisioner`, and `executeHostTool()` take a required `threadId`. Bridged tools get it in their context.
  - `@tanstack/ai-sandbox`: the harness tool bridge and `executeHostTool()` refuse a tool with `needsApproval`. Before, the tool ran with no approval. Remove `needsApproval`, or run the tool with an HTTP adapter.
  - `stream()` and `rpcStream()` pass the AG-UI `RunAgentInput` for the run as the fourth factory argument, the same body the HTTP adapters send. Read it on the server with `chatParamsFromRequestBody()` or `generationParamsFromBody()`, so `threadId`, `runId`, and interrupt `resume` reach a server function. `RunAgentInput` is exported from `@tanstack/ai/client`.
  - A generation `fetcher` gets `threadId` and `runId` in its second argument, next to `signal` and `headers`. Pass them to the server generation call.
  - `generationParamsFromBody()` and `generationParamsFromRequest()` read the generation input from `forwardedProps`. A server that reads `body.data` gets `undefined`. Read `body.forwardedProps` instead. They also require `threadId` and `runId` and return them as strings, the same as `chatParamsFromRequestBody()` and the AG-UI `RunAgentInput`. A body that holds only the input is rejected.
  - Removed the readers for data saved in old 0.x formats (old Cloudflare run-log records, a bare `UIMessage[]` from client persistence, artifact records without `blobKey`).
  - Removed provider models that are shut down.
  - `@tanstack/ai-react-ui`, `@tanstack/ai-solid-ui`, and `@tanstack/ai-vue-ui` get no 1.0 release. Import from `@tanstack/ai-react/ui`, `@tanstack/ai-solid/ui`, or `@tanstack/ai-vue/ui`.

### Patch Changes

- Updated dependencies [[`fcbd199`](https://github.com/TanStack/ai/commit/fcbd199a66b553acef0b81bc76c4b4acd7fde6a9), [`9f5a18a`](https://github.com/TanStack/ai/commit/9f5a18a1837d54cc5dcb009837e23c16b4f55787), [`959f43e`](https://github.com/TanStack/ai/commit/959f43e4b11112f2c097f642bdec34d8d0f83e27), [`39c1c79`](https://github.com/TanStack/ai/commit/39c1c79dc9b6c21329f659d9b4ba6968e9496983), [`fa2a291`](https://github.com/TanStack/ai/commit/fa2a291f5526f6dec9a91fe5b71de15dfaf59ec7), [`f7e7cce`](https://github.com/TanStack/ai/commit/f7e7cce8f2d543a7480b626b7985417e054bfd8d), [`7a0a48b`](https://github.com/TanStack/ai/commit/7a0a48bac8b531a90e768c87cb645da2fc8d3f31), [`468063c`](https://github.com/TanStack/ai/commit/468063c07cd904be97b154b415163c23510834b2), [`fe83aa0`](https://github.com/TanStack/ai/commit/fe83aa05fe2346c50693664d4a4896d4fc1fea5a), [`781a3a8`](https://github.com/TanStack/ai/commit/781a3a82c870e246deff23c7aca32094e9aaaf2f), [`39abb7e`](https://github.com/TanStack/ai/commit/39abb7ed172b4357bc04a39fc6cf7c3577f77cf3), [`f1b3f65`](https://github.com/TanStack/ai/commit/f1b3f65a59fb75116bd52abbb162cab8c763d10e)]:
  - @tanstack/ai@1.0.0
  - @tanstack/ai-client@1.0.0

## 0.9.1

### Patch Changes

- Updated dependencies [[`824ee98`](https://github.com/TanStack/ai/commit/824ee98060983dd2b5728f288cecefa6a1250325)]:
  - @tanstack/ai@0.71.0
  - @tanstack/ai-client@0.40.1

## 0.9.0

### Minor Changes

- [#1232](https://github.com/TanStack/ai/pull/1232) [`ef6c44f`](https://github.com/TanStack/ai/commit/ef6c44f75dd0e5c1f9187a2093d9fa1347acb85b) - Hold client UI state in a TanStack Store atom. Framework hooks read `getSnapshot()` instead of copying fields through change callbacks. React `useChat()` first commits `initialMessages` and `initialResumeSnapshot`, then applies browser persistence after attach. This timing applies to client-only rendering and keeps the server snapshot stable during SSR hydration. Until the stored transcript is applied, `isHydrating` is `true`.

  The snapshot `messages` and `queue` arrays are frozen in every adapter. An in-place change such as `messages.push()` throws a `TypeError`. Use `setMessages` to change messages. The hook return types now show this: `messages` and `queue` are `ReadonlyArray`, and so is `RealtimeClientState.messages`. If you pass `messages` to your own component or function, type that parameter as `ReadonlyArray<UIMessage>`.

  Snapshot message `parts` are frozen at runtime too, but their TypeScript type stays mutable, because a readonly part list is not assignable to `UIMessage`. Tool `input`, `output`, and subagent transcripts on a snapshot are copies.

  A message or part that did not change keeps the same object from one snapshot to the next. Memoized message rows do not render again when a different message streams.

  `ChatClient` adds `subscribeSnapshot` / `getSnapshot`. The live connection method stays `subscribe()`. Generation, video, realtime, and BYOK clients expose `subscribe` / `getSnapshot`. `AudioRecorder.subscribe` still passes the new state value.

  `RealtimeClient` behavior changes: when `connect()` connects, it clears the messages and the pending user and assistant transcripts from the previous session. A transcript that arrives while the microphone starts is kept. A failed connection keeps the previous transcript. `interrupt()` now clears `pendingAssistantTranscript`.

  `setMessages` accepts the hook's readonly `messages`, including nested subagent cards. A listener that throws does not skip the other listeners in any client, and it does not leave `isLoading` stuck. The error goes to `reportError` in the browser and to `console.error` in other runtimes.

### Patch Changes

- Updated dependencies [[`1d0f8f1`](https://github.com/TanStack/ai/commit/1d0f8f11f4e781c4ecc38baa99c30320b593c555), [`1d0f8f1`](https://github.com/TanStack/ai/commit/1d0f8f11f4e781c4ecc38baa99c30320b593c555), [`ef6c44f`](https://github.com/TanStack/ai/commit/ef6c44f75dd0e5c1f9187a2093d9fa1347acb85b), [`5f95dbd`](https://github.com/TanStack/ai/commit/5f95dbd08f2780442000ac52074ea747d1b44187), [`3170517`](https://github.com/TanStack/ai/commit/3170517d1c3faa0c1ee6fb004b8a551978fa2a7b), [`3292bad`](https://github.com/TanStack/ai/commit/3292bad7b26990c5aa4676cc9d9fe33b1741fc1a), [`3170517`](https://github.com/TanStack/ai/commit/3170517d1c3faa0c1ee6fb004b8a551978fa2a7b), [`4298480`](https://github.com/TanStack/ai/commit/429848047c8c514f29855f8a99a7260253eb5d5b), [`f68da51`](https://github.com/TanStack/ai/commit/f68da51f63f999b70ac7aaf5aebc0109a7e9daf7), [`30fa651`](https://github.com/TanStack/ai/commit/30fa651d173e519db8de50c9f888ded71b951640), [`1d0f8f1`](https://github.com/TanStack/ai/commit/1d0f8f11f4e781c4ecc38baa99c30320b593c555), [`3170517`](https://github.com/TanStack/ai/commit/3170517d1c3faa0c1ee6fb004b8a551978fa2a7b), [`3170517`](https://github.com/TanStack/ai/commit/3170517d1c3faa0c1ee6fb004b8a551978fa2a7b)]:
  - @tanstack/ai@0.70.0
  - @tanstack/ai-client@0.40.0

## 0.8.0

### Minor Changes

- [#1700](https://github.com/TanStack/ai/pull/1700) [`77140d1`](https://github.com/TanStack/ai/commit/77140d1d1d612f374e0c339b0bc5f2b7eff51d1e) - Require octane `>=0.12.0`.
  - Octane 0.12 removed `Context.Provider`. `UI.Provider` and the other chat UI parts now render each context directly.
  - Projects that compile the adapter's `.tsrx` source need `@tsrx/oxc` installed. Octane 0.12 made it an optional peer.

### Patch Changes

- Updated dependencies [[`1bfcee3`](https://github.com/TanStack/ai/commit/1bfcee35bb3cf0ff3aac005440c842e66c3d687d), [`412b0fe`](https://github.com/TanStack/ai/commit/412b0fea4f4bb569998c3d253d174efd7b501e3c), [`a0150c2`](https://github.com/TanStack/ai/commit/a0150c26b9e2b6050663450171e36a9dfa80915b), [`b881627`](https://github.com/TanStack/ai/commit/b881627d51076dcc1af031ac951046e2fb7d84c4), [`fac0555`](https://github.com/TanStack/ai/commit/fac055559de98eb0fa23a0bc725808033ba3c2fc), [`6774e80`](https://github.com/TanStack/ai/commit/6774e803da3205101613ab2857c9ed4fbf975681), [`5bd27f2`](https://github.com/TanStack/ai/commit/5bd27f2fc94ebfb6d11bfb28d46d5d858310805e), [`c20f7b0`](https://github.com/TanStack/ai/commit/c20f7b021aa618fbfcc114b3f0bef5e888ff6b84), [`cef1911`](https://github.com/TanStack/ai/commit/cef19119c76fc5f618d6c971efbc486323b213c3), [`51f72fb`](https://github.com/TanStack/ai/commit/51f72fbf60e201f9c8d014aefa6406e777c05d6a), [`6f1e559`](https://github.com/TanStack/ai/commit/6f1e55934fe95ddf2bf3fb3031488a713e48c7af), [`cef1911`](https://github.com/TanStack/ai/commit/cef19119c76fc5f618d6c971efbc486323b213c3), [`7532b2b`](https://github.com/TanStack/ai/commit/7532b2b09188ebd1095a60a7c5df6ef08b06916c), [`1bfcee3`](https://github.com/TanStack/ai/commit/1bfcee35bb3cf0ff3aac005440c842e66c3d687d), [`78edeb2`](https://github.com/TanStack/ai/commit/78edeb20a5ba89f2513c3f46f1267a7ed7185045), [`44e3a0a`](https://github.com/TanStack/ai/commit/44e3a0a89c86defebd38b2221dd3b7725a12839a), [`7532b2b`](https://github.com/TanStack/ai/commit/7532b2b09188ebd1095a60a7c5df6ef08b06916c), [`7a5c0d6`](https://github.com/TanStack/ai/commit/7a5c0d6fc1541187a7f01b444bc07a0478274bcb), [`b881627`](https://github.com/TanStack/ai/commit/b881627d51076dcc1af031ac951046e2fb7d84c4)]:
  - @tanstack/ai@0.69.0
  - @tanstack/ai-client@0.39.3

## 0.7.3

### Patch Changes

- Updated dependencies [[`723b4a4`](https://github.com/TanStack/ai/commit/723b4a4e8432825374d4980cc74c5f66dc7d1122), [`d84a49e`](https://github.com/TanStack/ai/commit/d84a49e5fef03499b10f63255880d056a55767a3)]:
  - @tanstack/ai@0.68.0
  - @tanstack/ai-client@0.39.2

## 0.7.2

### Patch Changes

- Updated dependencies [[`7dbfaf6`](https://github.com/TanStack/ai/commit/7dbfaf6c37a3d97de3b1f5bdb87be8bbbe2b0164), [`88fd67c`](https://github.com/TanStack/ai/commit/88fd67cd7ddfbe2b154173d2395b2c0338e97644), [`3aa2e3d`](https://github.com/TanStack/ai/commit/3aa2e3d95e2dcb1c14b4fda3bcdbdf3152582092), [`c5ae415`](https://github.com/TanStack/ai/commit/c5ae4152d0a040bb6ce7321e16b7ee66d3c36f96), [`13ba1b0`](https://github.com/TanStack/ai/commit/13ba1b0e47dc822f10f6c5133184f92c2eb0a013), [`377262c`](https://github.com/TanStack/ai/commit/377262c0b4e5f59f8fd467a831b9341cc705077e)]:
  - @tanstack/ai@0.67.0
  - @tanstack/ai-client@0.39.1

## 0.7.1

### Patch Changes

- [#1658](https://github.com/TanStack/ai/pull/1658) [`f687c54`](https://github.com/TanStack/ai/commit/f687c54ae4b8a67f2154ff9dea0319b8d2712856) - Breaking: `chat({ stream: false })` and `streamToText()` now return a `ChatResult` with `text` and `chunks`, not a string. The chunks keep the tool calls and interrupt outcomes that the string lost. To migrate, change `const text = await chat({ stream: false })` to `const { text } = await chat({ stream: false })`.

  Add a JSON transport for hosts that cannot stream a response. On the server, `toJsonResponse()` sends a run as one JSON body, and `resumeJsonResponse()` sends the rest of a durable run. On the client, the `fetchJson()` connection adapter reads that body and asks again until the run is done. Each framework package re-exports `fetchJson`.

- Updated dependencies [[`f687c54`](https://github.com/TanStack/ai/commit/f687c54ae4b8a67f2154ff9dea0319b8d2712856), [`fb55bcb`](https://github.com/TanStack/ai/commit/fb55bcba5193d4465f43006505918a2dc4472ec4), [`2fc2315`](https://github.com/TanStack/ai/commit/2fc2315a3cd5cc0870b2b8a095be6dad0fa53c30), [`630ec86`](https://github.com/TanStack/ai/commit/630ec86e9997fabe046cae1a491060d72cbc71ea)]:
  - @tanstack/ai@0.66.0
  - @tanstack/ai-client@0.39.0

## 0.7.0

### Minor Changes

- [#1645](https://github.com/TanStack/ai/pull/1645) [`807c5e1`](https://github.com/TanStack/ai/commit/807c5e11dd1560e0fe47ae2dbc90f2513507f7cc) - `StructuredOutputPart.data` is no longer optional when `status` is `'complete'`. After you check `part.status === 'complete'`, TypeScript knows `part.data` is set.

  Migration: if you validate messages with a schema typed as `UIMessage` (for example `z.ZodType<UIMessage>`), split the `structured-output` part by `status`. Give `'complete'` a required `data` field.

  Add `isHydrating` to `useChat` (and `injectChat`, `createChat`) and an `onHydratingChange` callback plus `getIsHydrating()` to `ChatClient`. It is `true` while the chat is rebuilt from persistence (the server hydrate with `persistence: true`, or an async storage adapter). It turns `false` when the transcript is in place and any in-flight run is re-joined, or when the load fails.

### Patch Changes

- Updated dependencies [[`807c5e1`](https://github.com/TanStack/ai/commit/807c5e11dd1560e0fe47ae2dbc90f2513507f7cc)]:
  - @tanstack/ai@0.65.1
  - @tanstack/ai-client@0.38.0

## 0.6.6

### Patch Changes

- Updated dependencies [[`7b6b1a9`](https://github.com/TanStack/ai/commit/7b6b1a99d45e40165f0a1f833a04e793a09275de), [`592c72c`](https://github.com/TanStack/ai/commit/592c72c2aa2cc3ea40942d96095170b3b4cbbd66), [`592c72c`](https://github.com/TanStack/ai/commit/592c72c2aa2cc3ea40942d96095170b3b4cbbd66), [`592c72c`](https://github.com/TanStack/ai/commit/592c72c2aa2cc3ea40942d96095170b3b4cbbd66), [`592c72c`](https://github.com/TanStack/ai/commit/592c72c2aa2cc3ea40942d96095170b3b4cbbd66), [`82291b2`](https://github.com/TanStack/ai/commit/82291b22941d2c813ff0050fc9d41b024480153d), [`ff3a66e`](https://github.com/TanStack/ai/commit/ff3a66ed8f628d45b282316fab337d3ed19f34cd), [`560c76f`](https://github.com/TanStack/ai/commit/560c76fd638b5691e195e1d0619fee8a78d98c20), [`4b9dcb4`](https://github.com/TanStack/ai/commit/4b9dcb44d8fe1e7c933b79c23d8f072e7bc300f4), [`30254ad`](https://github.com/TanStack/ai/commit/30254ad70161894d232d3b45e3b21f45d49f336e), [`40fdd22`](https://github.com/TanStack/ai/commit/40fdd22ce05d55e71514b4cc80b1c28cefb4a431)]:
  - @tanstack/ai@0.65.0
  - @tanstack/ai-client@0.37.0

## 0.6.5

### Patch Changes

- Updated dependencies [[`4c57d04`](https://github.com/TanStack/ai/commit/4c57d04f0f5dd98e176386f3208b68daf9e7d929), [`e436250`](https://github.com/TanStack/ai/commit/e4362509fd7becad7175ce895178cd3b107fcd4b), [`4c57d04`](https://github.com/TanStack/ai/commit/4c57d04f0f5dd98e176386f3208b68daf9e7d929)]:
  - @tanstack/ai-client@0.36.2
  - @tanstack/ai@0.64.1

## 0.6.4

### Patch Changes

- Updated dependencies [[`3a09cf0`](https://github.com/TanStack/ai/commit/3a09cf04431a45810051ea5df6bb3935af421ddb), [`ee726f5`](https://github.com/TanStack/ai/commit/ee726f537dbb036d5edb756b92739afaa7573824), [`a5fce7f`](https://github.com/TanStack/ai/commit/a5fce7f95b8b9c6eb57697aa1e3f587bf27483b9), [`94116ad`](https://github.com/TanStack/ai/commit/94116ad137015b6f62fe62b4c06a335dbde36a49)]:
  - @tanstack/ai@0.64.0
  - @tanstack/ai-client@0.36.1

## 0.6.3

### Patch Changes

- Updated dependencies [[`37b2826`](https://github.com/TanStack/ai/commit/37b282655ea9c780e9793ef33013d64b1bf88625), [`8e8ee26`](https://github.com/TanStack/ai/commit/8e8ee26959a471bb6fac180ded3a9a048ae93609), [`c5c1996`](https://github.com/TanStack/ai/commit/c5c19961b8c98497fd88ae93c5d6330d7b2ecb6a), [`3e30cde`](https://github.com/TanStack/ai/commit/3e30cde8ae7f5be7be3bc9c4f30c842159fc7edf), [`0eb8f0b`](https://github.com/TanStack/ai/commit/0eb8f0b7f4ffa0133a814f8fcfccbc1acedd7488), [`f44b6b2`](https://github.com/TanStack/ai/commit/f44b6b22578b893501e05612f02ea1aaee0951d3), [`d632d41`](https://github.com/TanStack/ai/commit/d632d41df227bf11bc3cdbf5542823f87562b3d4)]:
  - @tanstack/ai@0.63.0
  - @tanstack/ai-client@0.36.0

## 0.6.2

### Patch Changes

- Updated dependencies [[`dc11e34`](https://github.com/TanStack/ai/commit/dc11e34c3a37cdcd94f24293d25efad423b68a41), [`a450d00`](https://github.com/TanStack/ai/commit/a450d007a039610994342dd9c3387f880a4eb992), [`c54e20c`](https://github.com/TanStack/ai/commit/c54e20cf5be8e1f73e0be661e242391fa0e4633e), [`73f25f7`](https://github.com/TanStack/ai/commit/73f25f7c60ac022bcfd1cbb0b95c9e03787ee1e2), [`a56192e`](https://github.com/TanStack/ai/commit/a56192eafa0da2ccca2d576dc4371b196355c605), [`740ae66`](https://github.com/TanStack/ai/commit/740ae6664d358f00deddf72319ef947fe3bb0935), [`5099a32`](https://github.com/TanStack/ai/commit/5099a32cbfb6c77e335769793415fe7e90bb17d8), [`820429f`](https://github.com/TanStack/ai/commit/820429fa9bea8ba220cf073406760475ac07b112), [`0abae97`](https://github.com/TanStack/ai/commit/0abae97f94fe4d37523f8a6427972ae7fe3b7fde), [`8c68c2d`](https://github.com/TanStack/ai/commit/8c68c2d9750bcc818201089bbbb7d90aa26d99a1)]:
  - @tanstack/ai-client@0.35.2
  - @tanstack/ai@0.62.0

## 0.6.1

### Patch Changes

- Updated dependencies [[`54d39d3`](https://github.com/TanStack/ai/commit/54d39d30704bbdbdccea756af31530cc6713fc2e), [`e4827e2`](https://github.com/TanStack/ai/commit/e4827e223a84dcfaeead4ff0575a74ba0ba1a60b), [`a620c90`](https://github.com/TanStack/ai/commit/a620c90dcfab7de11da930926f57c5148e8da127), [`2d047c5`](https://github.com/TanStack/ai/commit/2d047c5cf5f25c244c05f0cb0e816b9634616fbb), [`74b5823`](https://github.com/TanStack/ai/commit/74b582305471eaf37a3b68595e60ed1a6f42d914), [`abb0169`](https://github.com/TanStack/ai/commit/abb0169bf96c38f59791450ce060d089a7fcd26e), [`ed87986`](https://github.com/TanStack/ai/commit/ed87986069bcfe42a51cedf1365cc10662b0e088), [`a0f7c14`](https://github.com/TanStack/ai/commit/a0f7c14a9d9a4b2e72e87b976f46d193deb5921b)]:
  - @tanstack/ai@0.61.0
  - @tanstack/ai-client@0.35.1

## 0.6.0

### Minor Changes

- [#1466](https://github.com/TanStack/ai/pull/1466) [`012fb0a`](https://github.com/TanStack/ai/commit/012fb0af0d9a3f4bf7e450882c41f0394571248d) - Give the WebMCP tools on a page to your chat as client tools.
  - `getWebMCPTools()` and `subscribeWebMCPTools()` in `@tanstack/ai-client` read `document.modelContext` and return client tools. Each tool runs through WebMCP `executeTool()`. A `filter` option skips tools. Every framework package re-exports both functions.
  - Reject duplicate page tool names after filtering so tools from different frames cannot silently replace each other in chat.
  - New framework APIs return a reactive list: `usePageWebMCPTools` (React, Preact, Octane, Vue, Solid), `createPageWebMCPTools` (Svelte, Remix), and `injectPageWebMCPTools` (Angular).
  - The chat APIs in Preact, Vue, Solid, Svelte, Remix, and Angular now pick up `tools` that change after the chat is created. Vue accepts a ref or getter. Angular accepts a `Signal` or getter. Solid, Svelte, and Remix read a `get tools()` getter.
  - `useWebMCPTools`, `createWebMCPTools`, and `injectWebMCPTools` are now `useRegisterWebMCPTools`, `createRegisterWebMCPTools`, and `injectRegisterWebMCPTools`. The old names and their options types still work, but they are deprecated. They will be removed in 1.0.0.

### Patch Changes

- Updated dependencies [[`ef0a00f`](https://github.com/TanStack/ai/commit/ef0a00f09059abfd9e96eb1367e8ff0280458abd), [`012fb0a`](https://github.com/TanStack/ai/commit/012fb0af0d9a3f4bf7e450882c41f0394571248d)]:
  - @tanstack/ai@0.60.0
  - @tanstack/ai-client@0.35.0

## 0.5.4

### Patch Changes

- Updated dependencies [[`9ab4f76`](https://github.com/TanStack/ai/commit/9ab4f7691f39884eebe8153caa9653926ae12fd0), [`9ab4f76`](https://github.com/TanStack/ai/commit/9ab4f7691f39884eebe8153caa9653926ae12fd0), [`9ab4f76`](https://github.com/TanStack/ai/commit/9ab4f7691f39884eebe8153caa9653926ae12fd0), [`9ab4f76`](https://github.com/TanStack/ai/commit/9ab4f7691f39884eebe8153caa9653926ae12fd0)]:
  - @tanstack/ai@0.59.0
  - @tanstack/ai-client@0.34.0

## 0.5.3

### Patch Changes

- Updated dependencies [[`796f2b5`](https://github.com/TanStack/ai/commit/796f2b5f7c05debe251ad3ecd4073d8cd119b3db)]:
  - @tanstack/ai@0.58.0
  - @tanstack/ai-client@0.33.2

## 0.5.2

### Patch Changes

- Updated dependencies [[`04bfd8c`](https://github.com/TanStack/ai/commit/04bfd8c26ce337cca53f3f8d286f14ed0432a329), [`254ab5f`](https://github.com/TanStack/ai/commit/254ab5ff5b0a9ca945cb313588f4b56394c7ecf7)]:
  - @tanstack/ai@0.57.0
  - @tanstack/ai-client@0.33.1

## 0.5.1

### Patch Changes

- Updated dependencies [[`7c4b25e`](https://github.com/TanStack/ai/commit/7c4b25ebefc64e4f209c282788f515939eca02e9), [`f60f736`](https://github.com/TanStack/ai/commit/f60f73612dd7621e2f1ad76abb1a640307dea3c6)]:
  - @tanstack/ai@0.56.0
  - @tanstack/ai-client@0.33.0

## 0.5.0

### Minor Changes

- [#1408](https://github.com/TanStack/ai/pull/1408) [`62ba217`](https://github.com/TanStack/ai/commit/62ba217d31231fe3ff43ae71b649e047d3a6c1b1) - Re-export the headless client from every framework package, and add a `/byok` subpath so you can import `defineByok` without installing `@tanstack/ai-client`.

### Patch Changes

- Updated dependencies [[`db79c23`](https://github.com/TanStack/ai/commit/db79c23e0591bf42f64e7809d3d50bf6950c2e61), [`3852e16`](https://github.com/TanStack/ai/commit/3852e16158168b911f544f6a23f377fb3db9cd45)]:
  - @tanstack/ai-client@0.32.1

## 0.4.0

### Minor Changes

- [#1400](https://github.com/TanStack/ai/pull/1400) [`0945a79`](https://github.com/TanStack/ai/commit/0945a79b0923b31a5122d0bf28c115879341a410) - Page long chat threads on hydrate. Pass `history: { pageSize }` with `persistence: true`. Then call `loadOlderMessages()` to prepend older turns. `withPersistence` merges incoming messages by id so a short client list keeps stored extras. `loadThread` accepts optional `limit` / `before` and can return a `MessagePage`.

### Patch Changes

- Updated dependencies [[`fa13446`](https://github.com/TanStack/ai/commit/fa13446fab9b9048de9433a5ebf55bc626f5fd74), [`0945a79`](https://github.com/TanStack/ai/commit/0945a79b0923b31a5122d0bf28c115879341a410)]:
  - @tanstack/ai@0.55.0
  - @tanstack/ai-client@0.32.0

## 0.3.1

### Patch Changes

- Updated dependencies [[`8de8242`](https://github.com/TanStack/ai/commit/8de8242beb973cc6b1d1d781c81d922bd296736e), [`c17bc95`](https://github.com/TanStack/ai/commit/c17bc951ca783d8023bf54d69035c19c0c72ea2f), [`53e2ec0`](https://github.com/TanStack/ai/commit/53e2ec082b40d8c3fcd09f408c29f0b895436198), [`8689cb5`](https://github.com/TanStack/ai/commit/8689cb5ed7fadfb6ca7208e989422bde9e8c6145), [`6269eff`](https://github.com/TanStack/ai/commit/6269eff90e770205ffd9cae8c5989b8ff02b57ce)]:
  - @tanstack/ai-client@0.31.1
  - @tanstack/ai@0.54.0

## 0.3.0

### Minor Changes

- [#1302](https://github.com/TanStack/ai/pull/1302) [`82ced0f`](https://github.com/TanStack/ai/commit/82ced0f5018297e5756828ecc4d312ba78adeaab) - Add the `registerWebMCPTools` registrar to `@tanstack/ai-client`. Each framework package adds a lifecycle wrapper through `useWebMCPTools`, `createWebMCPTools`, or `injectWebMCPTools`.

### Patch Changes

- Updated dependencies [[`21775ee`](https://github.com/TanStack/ai/commit/21775ee2d23dd594cdc184678ff587341bd74871), [`82ced0f`](https://github.com/TanStack/ai/commit/82ced0f5018297e5756828ecc4d312ba78adeaab)]:
  - @tanstack/ai@0.53.0
  - @tanstack/ai-client@0.31.0

## 0.2.0

### Minor Changes

- [#1252](https://github.com/TanStack/ai/pull/1252) [`a4ab03e`](https://github.com/TanStack/ai/commit/a4ab03e213dcda2cd1120c9e7bf4824650996fae) - Add typed headless chat UI on `@tanstack/ai-preact/ui`, `@tanstack/ai-octane/ui`, and `@tanstack/ai-angular/ui`.

  Preact and Octane match the React `createChatHook` factory (`useAppChat`, layout slots as components). Angular uses the same factory name and option groups, with `injectAppChat`, signal chat state, and standalone component classes.

### Patch Changes

- Updated dependencies [[`a4ab03e`](https://github.com/TanStack/ai/commit/a4ab03e213dcda2cd1120c9e7bf4824650996fae)]:
  - @tanstack/ai-client@0.30.0

## 0.1.6

### Patch Changes

- Updated dependencies [[`49fc54c`](https://github.com/TanStack/ai/commit/49fc54ca0aacf2fc60bb36647a61a23559dda4bc), [`e04ff6a`](https://github.com/TanStack/ai/commit/e04ff6abcb86c5ede17cd8c1c96df82e9aae03d7), [`e04ff6a`](https://github.com/TanStack/ai/commit/e04ff6abcb86c5ede17cd8c1c96df82e9aae03d7), [`e04ff6a`](https://github.com/TanStack/ai/commit/e04ff6abcb86c5ede17cd8c1c96df82e9aae03d7)]:
  - @tanstack/ai@0.52.0
  - @tanstack/ai-client@0.29.2

## 0.1.5

### Patch Changes

- Updated dependencies [[`5dc4e1a`](https://github.com/TanStack/ai/commit/5dc4e1a08728b410f85956093ccef621d12b4d6b), [`a7e0798`](https://github.com/TanStack/ai/commit/a7e079872af372496728d25e6ec23149cd5e04b9), [`6a083bf`](https://github.com/TanStack/ai/commit/6a083bfcfaa4fd0c83368c4d10067e5c2298e22c)]:
  - @tanstack/ai@0.51.0
  - @tanstack/ai-client@0.29.1

## 0.1.4

### Patch Changes

- Updated dependencies [[`62c19ed`](https://github.com/TanStack/ai/commit/62c19edce7a814d868491ca920003899ec4c486b), [`4e9c5d2`](https://github.com/TanStack/ai/commit/4e9c5d2887dc9a3d64fce6ed424aa68f451e20f6), [`62c19ed`](https://github.com/TanStack/ai/commit/62c19edce7a814d868491ca920003899ec4c486b)]:
  - @tanstack/ai@0.50.0
  - @tanstack/ai-client@0.29.0

## 0.1.3

### Patch Changes

- Updated dependencies [[`ad3840c`](https://github.com/TanStack/ai/commit/ad3840c44bd09860b29cd22f24a0cdce3adaf9dc), [`67ce4e5`](https://github.com/TanStack/ai/commit/67ce4e529c42e64d4591f996c7e3e32458d5dd7c), [`365efb8`](https://github.com/TanStack/ai/commit/365efb870e5a3fe084d0969f71781ffc772e39a0), [`a955710`](https://github.com/TanStack/ai/commit/a9557101048286c225145bad058ca81ff275b330), [`a74817a`](https://github.com/TanStack/ai/commit/a74817a38e8deb4c7ff86d81067db12befbadf5d)]:
  - @tanstack/ai-client@0.28.0
  - @tanstack/ai@0.49.1

## 0.1.2

### Patch Changes

- Updated dependencies [[`b7ebcb0`](https://github.com/TanStack/ai/commit/b7ebcb0bbe63e425facb5e38f138bd0cd36637dd)]:
  - @tanstack/ai@0.49.0
  - @tanstack/ai-client@0.27.0

## 0.1.1

### Patch Changes

- Updated dependencies [[`1c0415b`](https://github.com/TanStack/ai/commit/1c0415bec4bbefcd3abf784d0209af05aca5db46)]:
  - @tanstack/ai@0.48.0
  - @tanstack/ai-client@0.26.0

## 0.1.0

### Minor Changes

- [#1000](https://github.com/TanStack/ai/pull/1000) [`25f06d1`](https://github.com/TanStack/ai/commit/25f06d1ac7266d21bdbc30312ffb8228259444fd) - Add `@tanstack/ai-octane` — [Octane](https://github.com/octanejs/octane) bindings for TanStack AI.

  This is a port of `@octanejs/tanstack-ai@0.0.11`, which lived in the
  octanejs/octane repo as a temporary stopgap. The code moves here essentially
  unchanged apart from the rename; the runtime surface is the same.

  The package covers the `@tanstack/ai-react` hook surface — `useChat`,
  `useRealtimeChat`, `useMcpAppBridge`, `useGeneration`, `useGenerateImage` /
  `Audio` / `Speech` / `Video`, `useTranscription`, `useSummarize`,
  `useAudioRecorder` — plus the 30 `@tanstack/ai-client` convenience re-exports,
  reusing `@tanstack/ai` and `@tanstack/ai-client` unchanged. SSR through
  `octane/server` is supported and tested.

  Three defects found while reviewing the port were fixed rather than mirrored, and
  are covered by tests (each verified to fail if the fix is reverted). Issues are
  filed upstream so the React adapter can catch up:
  - `useAudioRecorder`'s transforming overload now requires `onComplete`.
    Previously, passing any unrelated option (`useAudioRecorder({ onError })`)
    matched it, inferred `TOnComplete` as `unknown`, and silently collapsed
    `recording`/`stop()` to `unknown`.
  - `useGeneration` spreads caller `devtools` metadata before the hardcoded
    `framework`/`hookName`, so a caller can no longer misattribute the binding in
    the devtools. The sibling hooks already ordered it this way.
  - `UseGenerationReturn` is now `<TInput, TOutput>` and types `generate` as
    `(input: TInput)` instead of widening to `(input: Record<string, any>)`, so
    required and narrow input fields are checked at the call site. This is the one
    place the public _type_ surface differs in shape from `@tanstack/ai-react`;
    the runtime surface is unchanged.

  Two other things to know:
  - Like Svelte packages shipping `.svelte`, this one publishes **uncompiled
    source**. The hook modules are `.tsrx` and are compiled by the consumer's
    Octane plugin, so there is no `dist` and `octane` is a required peer. The
    `.tsrx.d.ts` companions are checked declaration emits, so the full generic
    surface is preserved for TypeScript consumers.
  - `useChat` matches the current ChatClient shape: `threadId` identity, queue,
    `runId`, interrupts, `attach`/`detach`, and `SendMessageOptions`. The
    `./mcp-apps` subpath is not ported (it renders a React-only component). See
    `packages/ai-octane/status.json` for the full scope and divergence list.

### Patch Changes

- Updated dependencies [[`7c4b73a`](https://github.com/TanStack/ai/commit/7c4b73af5023e7ab7e113121644213c75d611aac), [`87e497f`](https://github.com/TanStack/ai/commit/87e497f2e282c2389579051ec743fa4cc8cf493e), [`2c7381c`](https://github.com/TanStack/ai/commit/2c7381c602d8fd05c20a0b41863f42b2568c0603), [`c0ba484`](https://github.com/TanStack/ai/commit/c0ba48402a807d6482e1cb36a0cf393d0cd26b2b), [`d34b6c0`](https://github.com/TanStack/ai/commit/d34b6c01fbc9ed83e5dc9bd2725eb05f6b03bfd4)]:
  - @tanstack/ai@0.47.3
  - @tanstack/ai-client@0.25.2
