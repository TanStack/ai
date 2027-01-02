# @tanstack/ai-typesafe

## 1.2.0

### Minor Changes

- [#2569](https://github.com/TanStack/ai/pull/2569) [`5a91c55`](https://github.com/TanStack/ai/commit/5a91c550c79f9bdb4d541ba11552bd37bad4797f) - `decide()` takes a `wrapFetch` option, the same as `chat()` and `generateTranscription()`. It wraps the fetch of that one evaluate request, so a call can send its own headers, such as a trace id, or time the request. The evaluate adapters of OpenAI, Gemini, OpenRouter, TypeSafe, Ollaya, Neon, Cloudflare (REST path), and Vercel AI Gateway support it. When the adapter config has its own `fetch`, the wrapper wraps that `fetch`.

### Patch Changes

- Updated dependencies [[`9ef2381`](https://github.com/TanStack/ai/commit/9ef238130d64ce40bb5a2f0f9b671ba9d82f1cec), [`2e9ecdd`](https://github.com/TanStack/ai/commit/2e9ecdd292cd334550f4d5bb3172c6e4c0ce1d1f), [`1c8900b`](https://github.com/TanStack/ai/commit/1c8900bc300ecc88d4633699269e8e46346422e8), [`5a91c55`](https://github.com/TanStack/ai/commit/5a91c550c79f9bdb4d541ba11552bd37bad4797f), [`c862527`](https://github.com/TanStack/ai/commit/c8625279e7552e610532e384ec352b6f9122bc16), [`9ff6a19`](https://github.com/TanStack/ai/commit/9ff6a19a2e95e650a4175b522bf9befc7eee97be), [`a85c206`](https://github.com/TanStack/ai/commit/a85c206322bf8948853fc6562f53518a88e24645), [`ac8aace`](https://github.com/TanStack/ai/commit/ac8aacede0d7badf39f51b317b90981b7ba03788), [`9c8c1a8`](https://github.com/TanStack/ai/commit/9c8c1a8eecf9706724a01d45ad6cc101bdb7b78c), [`45b204c`](https://github.com/TanStack/ai/commit/45b204cb89039ca56e36a6f74b5d13134545b99d), [`ab9eca4`](https://github.com/TanStack/ai/commit/ab9eca496e8f59842375b5335fc28a0f6bed9ed0), [`882f4a9`](https://github.com/TanStack/ai/commit/882f4a9d2ff1d4af11a1eadceda82d3b265f0819)]:
  - @tanstack/ai@1.18.0

## 1.1.1

### Patch Changes

- [#2105](https://github.com/TanStack/ai/pull/2105) [`58a8848`](https://github.com/TanStack/ai/commit/58a8848d61b92dd5bf09f77b6d40435a825837ad) - The provider clients now build their requests with a client that Kubb generates from the modelschemas OpenAPI document of each provider. Adapter options, results, errors, retries, and headers do not change. Calls that the documents do not describe (file uploads, job status, model lists) still use the hand-written code. `@tanstack/ai-utils` has a new `@tanstack/ai-utils/kubb` entry point with the shared runtime of the generated clients and `sendWith()`, which sends a generated request through a provider's own fetch code.

  `createElevenLabsClient()` takes an optional `fetch`, like the ElevenLabs SDK option of the same name.

  Each request body is now type-checked against the generated OpenAPI types. Groq, Lovable, Neon, and the Vercel AI Gateway type-check those bodies the same way.

  Breaking for `@tanstack/openai-base`: `OpenAIClientLike` takes the generated request body types, so an `OpenAI` or `AzureOpenAI` SDK instance type-checks as the adapter client only while the installed `openai` types agree with the generated ones. Build the client with `createOpenAIClient({ apiKey, baseURL })` instead. `@tanstack/openai-base` also exports the generated body types for speech, transcription, embeddings, image generation, image edit and video.

  `@tanstack/ai-mistral` sends a `json_schema` response format in snake_case on the streaming path, as the API expects. `@tanstack/ai-elevenlabs` sends a string `entityDetection` or `entityRedaction` value in transcription requests, where before it dropped it.

  Cohere (embed), Ollama (chat and embed), World Labs, Ollaya, TypeSafe and Reactor (session token) now send through generated clients too. World Labs no longer carries its own copy of the OpenAPI spec. Bedrock checks its Converse request bodies against the generated types and still sends through the AWS SDK. Muse checks its Chat Completions request against Meta's own generated types. Ollama requests built from adapter config no longer send the `ollama-js` `User-Agent`, and in Node an image string that is a local file path is sent as is, not read from disk.

  Breaking for `@tanstack/ai-fal`: the per-model types (`FalModelInput`, `FalModelOutput`, image sizes and video durations) come from the fal schemas on modelschemas instead of `@fal-ai/client`. Field types follow the live schemas, so some fields change (for example a duration that the API takes as a number). `*_url` and `*_urls` fields still accept a `Blob` for the client to upload.

  The Sora and Grok Imagine video duration tables are generated from the modelschemas video documents, as fal's are. The values do not change. `GROK_VIDEO_DURATIONS` now also lists `grok-imagine-video-1.5-lite` and leaves out `step`, which defaults to 1.

  The media-generation skill tells you to regenerate fal image fields with `pnpm generate:provider-clients`. It says fal video `duration` comes from the activity schemas.

- [#2754](https://github.com/TanStack/ai/pull/2754) [`c5075b9`](https://github.com/TanStack/ai/commit/c5075b9b1423173b9c9be9d1e2881892b5fc3e7b) - Honor the documented `timeout` config in the TypeSafe evaluate adapter. It was accepted but never read, so a hung request ran until the caller aborted it; the request now aborts after `timeout` milliseconds (30s by default, `0` or `Infinity` disables the deadline), combined with the caller's `abortSignal`.

- Updated dependencies [[`527cf12`](https://github.com/TanStack/ai/commit/527cf128cc953e85c1adfb954dd02035a4372ac0), [`4f2ed1c`](https://github.com/TanStack/ai/commit/4f2ed1c6153db2ca3b3b148662633a05169dc7de), [`0bddbb3`](https://github.com/TanStack/ai/commit/0bddbb3747e24731812c0c0e006d1592abdff65a), [`c3ae9e5`](https://github.com/TanStack/ai/commit/c3ae9e5d4eee76212fbb3ca1f55eb8914a6e9478), [`93dab2d`](https://github.com/TanStack/ai/commit/93dab2d8df36b4f544208c27ef54898d357f784d), [`f8160b5`](https://github.com/TanStack/ai/commit/f8160b5b7c4dd448c6298bdc193fa2df5b3a5563), [`76c4f52`](https://github.com/TanStack/ai/commit/76c4f524a8ebf20cf6833a69098ccfc18753eef7), [`6a18e9e`](https://github.com/TanStack/ai/commit/6a18e9e32c46b7be43b7fe92e2f56a5378990930), [`acc2a0b`](https://github.com/TanStack/ai/commit/acc2a0b441b7361e1f386d0d918a769d0fb8ddfa), [`97800bb`](https://github.com/TanStack/ai/commit/97800bb0cb951b8674f4d40279ac68d200be7211), [`58a8848`](https://github.com/TanStack/ai/commit/58a8848d61b92dd5bf09f77b6d40435a825837ad), [`b9302a1`](https://github.com/TanStack/ai/commit/b9302a1c2f8b3c06304e5def1a5e87b3964b5d3e), [`da2b8cd`](https://github.com/TanStack/ai/commit/da2b8cd3c1a3b88dd7fc8ab7cf69f03a44c64130), [`da2b8cd`](https://github.com/TanStack/ai/commit/da2b8cd3c1a3b88dd7fc8ab7cf69f03a44c64130), [`46d0819`](https://github.com/TanStack/ai/commit/46d08190890b5193e7df4d4530552a8b87a57570), [`a109380`](https://github.com/TanStack/ai/commit/a109380f16ba62453112b683e9de39a043cdc198), [`56293f8`](https://github.com/TanStack/ai/commit/56293f8563ab8ef54eaaef30c9a196a1fb7b52d2), [`0f69074`](https://github.com/TanStack/ai/commit/0f69074a50275719745b8dd2b8f76ce167c13368), [`d1d6881`](https://github.com/TanStack/ai/commit/d1d6881b7be20f078aa7c0af4a68dfdb0095fa94), [`892ab57`](https://github.com/TanStack/ai/commit/892ab57f87120ac5ebbcb281abe8d772c0297f7c), [`c6f5cec`](https://github.com/TanStack/ai/commit/c6f5cecbc931e1c3e1a0ab49ae9dfcbc91596c4b), [`6d1d821`](https://github.com/TanStack/ai/commit/6d1d821701cd4aa0321490f0aae987c5f19661a4), [`28a5f1f`](https://github.com/TanStack/ai/commit/28a5f1ff95ed02f26f035b3ee843604f24574a4f), [`bbcfb12`](https://github.com/TanStack/ai/commit/bbcfb12f1ef3b3b1bf9cae2240c849106604dcf2)]:
  - @tanstack/ai@1.17.0
  - @tanstack/ai-utils@1.3.0

## 1.1.0

### Minor Changes

- [#2254](https://github.com/TanStack/ai/pull/2254) [`afed460`](https://github.com/TanStack/ai/commit/afed460573b0e9a2d3672bbe777ed5ec6c28b6fc) - Every first-party adapter takes `defaultModelOptions`, of every kind: text, embedding, image, speech, transcription, audio, voice, video, live video, 3D model, 3D motion, world, rerank, summarize, and evaluate. Reactor, and the Gemini and OpenRouter evaluate adapters, have no model options to send, so they do not take it. Each activity (`chat()`, `embed()`, `generateImage()`, `generateSpeech()`, and the others) merges them under the `modelOptions` of each call, one level deep. A key that the call sets replaces the default key in full. A call key set to `undefined` keeps the default. The middleware, the devtools events or logs, and the adapter all get the merged value.

  ```ts
  const adapter = openaiImage('gpt-image-2.6-flare', {
    defaultModelOptions: { quality: 'high', output_format: 'webp' },
  })
  ```

  `summarize()` with a text-backed summarize adapter applies the `defaultModelOptions` of the wrapped text adapter. A `temperature` in those defaults replaces the built-in summarize temperature. A per-call `maxLength` replaces a token limit that only comes from the defaults.

  The OpenAI, Cloudflare, Ollaya, and TypeSafe evaluate adapters now send `modelOptions` in the request. Before, they did not send them.

  `ollamaText()`, `ollamaEmbedding()`, `tripo3dModel()`, and the summarize factories of every text provider take `defaultModelOptions` too.

  `ai-fal`: an explicit `size` on `generateImage()` or `generateVideo()` now replaces `image_size`, `aspect_ratio`, or `resolution` in `modelOptions`.

  `ai-uthana`: the `defaults` config option is deprecated. Use `defaultModelOptions`.

  `ai-ollama`: for a model name that is not in the model list, `modelOptions` no longer accepts `model`. The adapter sets the model.

  Custom adapters: each `Base*Adapter` class in `@tanstack/ai/adapters` takes `defaultModelOptions` in its constructor config and stores it. Pass it to `super()`. Do not declare the field again in the subclass. `DefaultModelOptionsConfig<TProviderOptions>` is the config type to extend.

### Patch Changes

- Updated dependencies [[`afed460`](https://github.com/TanStack/ai/commit/afed460573b0e9a2d3672bbe777ed5ec6c28b6fc), [`afed460`](https://github.com/TanStack/ai/commit/afed460573b0e9a2d3672bbe777ed5ec6c28b6fc), [`a88ee8d`](https://github.com/TanStack/ai/commit/a88ee8d963aa3693064282b2d7e19640472b484c), [`7ba3926`](https://github.com/TanStack/ai/commit/7ba3926652519bc0e1ea74e660ef7d0a0d6a37a6), [`7aacd3f`](https://github.com/TanStack/ai/commit/7aacd3fd0b24fb584d52fdf925c92faaef98ab87), [`1c55fd5`](https://github.com/TanStack/ai/commit/1c55fd51d2fcafb84f59295736bc42f6d2353868), [`2d89b06`](https://github.com/TanStack/ai/commit/2d89b062d92a3eef44406c015bf6d0ff2b47e6a4), [`a7501eb`](https://github.com/TanStack/ai/commit/a7501eb0a2223b079076bd106c257803742b0e6c), [`1c55fd5`](https://github.com/TanStack/ai/commit/1c55fd51d2fcafb84f59295736bc42f6d2353868)]:
  - @tanstack/ai@1.12.0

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

### Minor Changes

- [#1747](https://github.com/TanStack/ai/pull/1747) [`0e44e95`](https://github.com/TanStack/ai/commit/0e44e95a8dba1572295b505c398739147e111fa9) - The TypeSafe, Ollaya, OpenRouter and Vercel Gateway evaluate adapters now set `status` on the error they throw for an error response. `status` is the HTTP status code, so you can tell a rate limit (429) from a bad key (401) without parsing the message. The message does not change.

  ```ts
  if (error instanceof Error && 'status' in error && error.status === 429) {
    // wait, then call decide() again
  }
  ```

### Patch Changes

- Updated dependencies [[`fcbd199`](https://github.com/TanStack/ai/commit/fcbd199a66b553acef0b81bc76c4b4acd7fde6a9), [`39c1c79`](https://github.com/TanStack/ai/commit/39c1c79dc9b6c21329f659d9b4ba6968e9496983), [`959f43e`](https://github.com/TanStack/ai/commit/959f43e4b11112f2c097f642bdec34d8d0f83e27), [`39c1c79`](https://github.com/TanStack/ai/commit/39c1c79dc9b6c21329f659d9b4ba6968e9496983), [`fa2a291`](https://github.com/TanStack/ai/commit/fa2a291f5526f6dec9a91fe5b71de15dfaf59ec7), [`f7e7cce`](https://github.com/TanStack/ai/commit/f7e7cce8f2d543a7480b626b7985417e054bfd8d), [`7a0a48b`](https://github.com/TanStack/ai/commit/7a0a48bac8b531a90e768c87cb645da2fc8d3f31), [`468063c`](https://github.com/TanStack/ai/commit/468063c07cd904be97b154b415163c23510834b2), [`fe83aa0`](https://github.com/TanStack/ai/commit/fe83aa05fe2346c50693664d4a4896d4fc1fea5a), [`781a3a8`](https://github.com/TanStack/ai/commit/781a3a82c870e246deff23c7aca32094e9aaaf2f), [`39abb7e`](https://github.com/TanStack/ai/commit/39abb7ed172b4357bc04a39fc6cf7c3577f77cf3), [`f1b3f65`](https://github.com/TanStack/ai/commit/f1b3f65a59fb75116bd52abbb162cab8c763d10e)]:
  - @tanstack/ai@1.0.0
  - @tanstack/ai-utils@1.0.0

## 0.1.14

### Patch Changes

- Updated dependencies [[`824ee98`](https://github.com/TanStack/ai/commit/824ee98060983dd2b5728f288cecefa6a1250325)]:
  - @tanstack/ai@0.71.0

## 0.1.13

### Patch Changes

- Updated dependencies [[`1d0f8f1`](https://github.com/TanStack/ai/commit/1d0f8f11f4e781c4ecc38baa99c30320b593c555), [`1d0f8f1`](https://github.com/TanStack/ai/commit/1d0f8f11f4e781c4ecc38baa99c30320b593c555), [`5f95dbd`](https://github.com/TanStack/ai/commit/5f95dbd08f2780442000ac52074ea747d1b44187), [`3170517`](https://github.com/TanStack/ai/commit/3170517d1c3faa0c1ee6fb004b8a551978fa2a7b), [`3292bad`](https://github.com/TanStack/ai/commit/3292bad7b26990c5aa4676cc9d9fe33b1741fc1a), [`3170517`](https://github.com/TanStack/ai/commit/3170517d1c3faa0c1ee6fb004b8a551978fa2a7b), [`4298480`](https://github.com/TanStack/ai/commit/429848047c8c514f29855f8a99a7260253eb5d5b), [`f68da51`](https://github.com/TanStack/ai/commit/f68da51f63f999b70ac7aaf5aebc0109a7e9daf7), [`85c2956`](https://github.com/TanStack/ai/commit/85c2956c68f3226ef409b3a4e54d5be82198931e), [`30fa651`](https://github.com/TanStack/ai/commit/30fa651d173e519db8de50c9f888ded71b951640), [`1d0f8f1`](https://github.com/TanStack/ai/commit/1d0f8f11f4e781c4ecc38baa99c30320b593c555), [`3170517`](https://github.com/TanStack/ai/commit/3170517d1c3faa0c1ee6fb004b8a551978fa2a7b), [`3170517`](https://github.com/TanStack/ai/commit/3170517d1c3faa0c1ee6fb004b8a551978fa2a7b)]:
  - @tanstack/ai@0.70.0
  - @tanstack/ai-utils@0.5.0

## 0.1.12

### Patch Changes

- Updated dependencies [[`1bfcee3`](https://github.com/TanStack/ai/commit/1bfcee35bb3cf0ff3aac005440c842e66c3d687d), [`412b0fe`](https://github.com/TanStack/ai/commit/412b0fea4f4bb569998c3d253d174efd7b501e3c), [`a0150c2`](https://github.com/TanStack/ai/commit/a0150c26b9e2b6050663450171e36a9dfa80915b), [`b881627`](https://github.com/TanStack/ai/commit/b881627d51076dcc1af031ac951046e2fb7d84c4), [`fac0555`](https://github.com/TanStack/ai/commit/fac055559de98eb0fa23a0bc725808033ba3c2fc), [`6774e80`](https://github.com/TanStack/ai/commit/6774e803da3205101613ab2857c9ed4fbf975681), [`5bd27f2`](https://github.com/TanStack/ai/commit/5bd27f2fc94ebfb6d11bfb28d46d5d858310805e), [`c20f7b0`](https://github.com/TanStack/ai/commit/c20f7b021aa618fbfcc114b3f0bef5e888ff6b84), [`cef1911`](https://github.com/TanStack/ai/commit/cef19119c76fc5f618d6c971efbc486323b213c3), [`51f72fb`](https://github.com/TanStack/ai/commit/51f72fbf60e201f9c8d014aefa6406e777c05d6a), [`6f1e559`](https://github.com/TanStack/ai/commit/6f1e55934fe95ddf2bf3fb3031488a713e48c7af), [`eb4eea0`](https://github.com/TanStack/ai/commit/eb4eea05b6c53b748bba5fd414b04ce387ead05d), [`cef1911`](https://github.com/TanStack/ai/commit/cef19119c76fc5f618d6c971efbc486323b213c3), [`7532b2b`](https://github.com/TanStack/ai/commit/7532b2b09188ebd1095a60a7c5df6ef08b06916c), [`1bfcee3`](https://github.com/TanStack/ai/commit/1bfcee35bb3cf0ff3aac005440c842e66c3d687d), [`78edeb2`](https://github.com/TanStack/ai/commit/78edeb20a5ba89f2513c3f46f1267a7ed7185045), [`44e3a0a`](https://github.com/TanStack/ai/commit/44e3a0a89c86defebd38b2221dd3b7725a12839a), [`7532b2b`](https://github.com/TanStack/ai/commit/7532b2b09188ebd1095a60a7c5df6ef08b06916c), [`7a5c0d6`](https://github.com/TanStack/ai/commit/7a5c0d6fc1541187a7f01b444bc07a0478274bcb), [`b881627`](https://github.com/TanStack/ai/commit/b881627d51076dcc1af031ac951046e2fb7d84c4)]:
  - @tanstack/ai@0.69.0
  - @tanstack/ai-utils@0.4.2

## 0.1.11

### Patch Changes

- Updated dependencies [[`723b4a4`](https://github.com/TanStack/ai/commit/723b4a4e8432825374d4980cc74c5f66dc7d1122), [`d84a49e`](https://github.com/TanStack/ai/commit/d84a49e5fef03499b10f63255880d056a55767a3)]:
  - @tanstack/ai@0.68.0

## 0.1.10

### Patch Changes

- Updated dependencies [[`7dbfaf6`](https://github.com/TanStack/ai/commit/7dbfaf6c37a3d97de3b1f5bdb87be8bbbe2b0164), [`88fd67c`](https://github.com/TanStack/ai/commit/88fd67cd7ddfbe2b154173d2395b2c0338e97644), [`3aa2e3d`](https://github.com/TanStack/ai/commit/3aa2e3d95e2dcb1c14b4fda3bcdbdf3152582092), [`c5ae415`](https://github.com/TanStack/ai/commit/c5ae4152d0a040bb6ce7321e16b7ee66d3c36f96), [`13ba1b0`](https://github.com/TanStack/ai/commit/13ba1b0e47dc822f10f6c5133184f92c2eb0a013), [`377262c`](https://github.com/TanStack/ai/commit/377262c0b4e5f59f8fd467a831b9341cc705077e)]:
  - @tanstack/ai@0.67.0

## 0.1.9

### Patch Changes

- Updated dependencies [[`f687c54`](https://github.com/TanStack/ai/commit/f687c54ae4b8a67f2154ff9dea0319b8d2712856), [`fb55bcb`](https://github.com/TanStack/ai/commit/fb55bcba5193d4465f43006505918a2dc4472ec4), [`630ec86`](https://github.com/TanStack/ai/commit/630ec86e9997fabe046cae1a491060d72cbc71ea)]:
  - @tanstack/ai@0.66.0

## 0.1.8

### Patch Changes

- Updated dependencies [[`7b6b1a9`](https://github.com/TanStack/ai/commit/7b6b1a99d45e40165f0a1f833a04e793a09275de), [`592c72c`](https://github.com/TanStack/ai/commit/592c72c2aa2cc3ea40942d96095170b3b4cbbd66), [`592c72c`](https://github.com/TanStack/ai/commit/592c72c2aa2cc3ea40942d96095170b3b4cbbd66), [`592c72c`](https://github.com/TanStack/ai/commit/592c72c2aa2cc3ea40942d96095170b3b4cbbd66), [`592c72c`](https://github.com/TanStack/ai/commit/592c72c2aa2cc3ea40942d96095170b3b4cbbd66), [`82291b2`](https://github.com/TanStack/ai/commit/82291b22941d2c813ff0050fc9d41b024480153d), [`ff3a66e`](https://github.com/TanStack/ai/commit/ff3a66ed8f628d45b282316fab337d3ed19f34cd), [`560c76f`](https://github.com/TanStack/ai/commit/560c76fd638b5691e195e1d0619fee8a78d98c20), [`4b9dcb4`](https://github.com/TanStack/ai/commit/4b9dcb44d8fe1e7c933b79c23d8f072e7bc300f4), [`30254ad`](https://github.com/TanStack/ai/commit/30254ad70161894d232d3b45e3b21f45d49f336e), [`40fdd22`](https://github.com/TanStack/ai/commit/40fdd22ce05d55e71514b4cc80b1c28cefb4a431)]:
  - @tanstack/ai@0.65.0

## 0.1.7

### Patch Changes

- Updated dependencies [[`3a09cf0`](https://github.com/TanStack/ai/commit/3a09cf04431a45810051ea5df6bb3935af421ddb), [`ee726f5`](https://github.com/TanStack/ai/commit/ee726f537dbb036d5edb756b92739afaa7573824), [`a5fce7f`](https://github.com/TanStack/ai/commit/a5fce7f95b8b9c6eb57697aa1e3f587bf27483b9), [`94116ad`](https://github.com/TanStack/ai/commit/94116ad137015b6f62fe62b4c06a335dbde36a49)]:
  - @tanstack/ai@0.64.0

## 0.1.6

### Patch Changes

- Updated dependencies [[`37b2826`](https://github.com/TanStack/ai/commit/37b282655ea9c780e9793ef33013d64b1bf88625), [`8e8ee26`](https://github.com/TanStack/ai/commit/8e8ee26959a471bb6fac180ded3a9a048ae93609), [`c5c1996`](https://github.com/TanStack/ai/commit/c5c19961b8c98497fd88ae93c5d6330d7b2ecb6a), [`3e30cde`](https://github.com/TanStack/ai/commit/3e30cde8ae7f5be7be3bc9c4f30c842159fc7edf), [`0eb8f0b`](https://github.com/TanStack/ai/commit/0eb8f0b7f4ffa0133a814f8fcfccbc1acedd7488), [`f44b6b2`](https://github.com/TanStack/ai/commit/f44b6b22578b893501e05612f02ea1aaee0951d3), [`d632d41`](https://github.com/TanStack/ai/commit/d632d41df227bf11bc3cdbf5542823f87562b3d4)]:
  - @tanstack/ai@0.63.0

## 0.1.5

### Patch Changes

- Updated dependencies [[`a450d00`](https://github.com/TanStack/ai/commit/a450d007a039610994342dd9c3387f880a4eb992), [`c54e20c`](https://github.com/TanStack/ai/commit/c54e20cf5be8e1f73e0be661e242391fa0e4633e), [`a56192e`](https://github.com/TanStack/ai/commit/a56192eafa0da2ccca2d576dc4371b196355c605), [`740ae66`](https://github.com/TanStack/ai/commit/740ae6664d358f00deddf72319ef947fe3bb0935), [`5099a32`](https://github.com/TanStack/ai/commit/5099a32cbfb6c77e335769793415fe7e90bb17d8), [`820429f`](https://github.com/TanStack/ai/commit/820429fa9bea8ba220cf073406760475ac07b112), [`0abae97`](https://github.com/TanStack/ai/commit/0abae97f94fe4d37523f8a6427972ae7fe3b7fde), [`8c68c2d`](https://github.com/TanStack/ai/commit/8c68c2d9750bcc818201089bbbb7d90aa26d99a1)]:
  - @tanstack/ai@0.62.0

## 0.1.4

### Patch Changes

- Updated dependencies [[`54d39d3`](https://github.com/TanStack/ai/commit/54d39d30704bbdbdccea756af31530cc6713fc2e), [`2d047c5`](https://github.com/TanStack/ai/commit/2d047c5cf5f25c244c05f0cb0e816b9634616fbb), [`74b5823`](https://github.com/TanStack/ai/commit/74b582305471eaf37a3b68595e60ed1a6f42d914), [`abb0169`](https://github.com/TanStack/ai/commit/abb0169bf96c38f59791450ce060d089a7fcd26e), [`ed87986`](https://github.com/TanStack/ai/commit/ed87986069bcfe42a51cedf1365cc10662b0e088), [`a0f7c14`](https://github.com/TanStack/ai/commit/a0f7c14a9d9a4b2e72e87b976f46d193deb5921b)]:
  - @tanstack/ai@0.61.0

## 0.1.3

### Patch Changes

- Updated dependencies [[`ef0a00f`](https://github.com/TanStack/ai/commit/ef0a00f09059abfd9e96eb1367e8ff0280458abd)]:
  - @tanstack/ai@0.60.0

## 0.1.2

### Patch Changes

- Updated dependencies [[`9ab4f76`](https://github.com/TanStack/ai/commit/9ab4f7691f39884eebe8153caa9653926ae12fd0), [`9ab4f76`](https://github.com/TanStack/ai/commit/9ab4f7691f39884eebe8153caa9653926ae12fd0), [`9ab4f76`](https://github.com/TanStack/ai/commit/9ab4f7691f39884eebe8153caa9653926ae12fd0)]:
  - @tanstack/ai@0.59.0

## 0.1.1

### Patch Changes

- Updated dependencies [[`796f2b5`](https://github.com/TanStack/ai/commit/796f2b5f7c05debe251ad3ecd4073d8cd119b3db)]:
  - @tanstack/ai@0.58.0

## 0.1.0

### Minor Changes

- [#1419](https://github.com/TanStack/ai/pull/1419) [`04bfd8c`](https://github.com/TanStack/ai/commit/04bfd8c26ce337cca53f3f8d286f14ed0432a329) - Add decide() and TypeSafe Jev evaluate adapters.

  Callers await one decide({ adapter, state, questions }) call.
  Questions use choice(), score(), and boolean(). Answers sit on the result (value, probability, confidence). Usage sits on result.meta.

  Jev transports:
  - @tanstack/ai-typesafe (typesafeDecider)
  - @tanstack/ai-openrouter (openRouterDecider)
  - @tanstack/ai-vercel-gateway (vercelGatewayDecider)
  - @tanstack/ai-cloudflare (cloudflareDecider)

### Patch Changes

- Updated dependencies [[`04bfd8c`](https://github.com/TanStack/ai/commit/04bfd8c26ce337cca53f3f8d286f14ed0432a329), [`254ab5f`](https://github.com/TanStack/ai/commit/254ab5ff5b0a9ca945cb313588f4b56394c7ecf7)]:
  - @tanstack/ai@0.57.0
