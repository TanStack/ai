# @tanstack/ai-neon

## 0.5.0

### Minor Changes

- [#2569](https://github.com/TanStack/ai/pull/2569) [`5a91c55`](https://github.com/TanStack/ai/commit/5a91c550c79f9bdb4d541ba11552bd37bad4797f) - `decide()` takes a `wrapFetch` option, the same as `chat()` and `generateTranscription()`. It wraps the fetch of that one evaluate request, so a call can send its own headers, such as a trace id, or time the request. The evaluate adapters of OpenAI, Gemini, OpenRouter, TypeSafe, Ollaya, Neon, Cloudflare (REST path), and Vercel AI Gateway support it. When the adapter config has its own `fetch`, the wrapper wraps that `fetch`.

### Patch Changes

- Updated dependencies [[`9ef2381`](https://github.com/TanStack/ai/commit/9ef238130d64ce40bb5a2f0f9b671ba9d82f1cec), [`2e9ecdd`](https://github.com/TanStack/ai/commit/2e9ecdd292cd334550f4d5bb3172c6e4c0ce1d1f), [`c498aa3`](https://github.com/TanStack/ai/commit/c498aa305f29d1d733d5f83e8256ea03d52b5752), [`1c8900b`](https://github.com/TanStack/ai/commit/1c8900bc300ecc88d4633699269e8e46346422e8), [`97df499`](https://github.com/TanStack/ai/commit/97df499e359b0f7954baed87404435aade507797), [`5a91c55`](https://github.com/TanStack/ai/commit/5a91c550c79f9bdb4d541ba11552bd37bad4797f), [`c862527`](https://github.com/TanStack/ai/commit/c8625279e7552e610532e384ec352b6f9122bc16), [`9ff6a19`](https://github.com/TanStack/ai/commit/9ff6a19a2e95e650a4175b522bf9befc7eee97be), [`a85c206`](https://github.com/TanStack/ai/commit/a85c206322bf8948853fc6562f53518a88e24645), [`ac8aace`](https://github.com/TanStack/ai/commit/ac8aacede0d7badf39f51b317b90981b7ba03788), [`9c8c1a8`](https://github.com/TanStack/ai/commit/9c8c1a8eecf9706724a01d45ad6cc101bdb7b78c), [`45b204c`](https://github.com/TanStack/ai/commit/45b204cb89039ca56e36a6f74b5d13134545b99d), [`ab9eca4`](https://github.com/TanStack/ai/commit/ab9eca496e8f59842375b5335fc28a0f6bed9ed0), [`882f4a9`](https://github.com/TanStack/ai/commit/882f4a9d2ff1d4af11a1eadceda82d3b265f0819)]:
  - @tanstack/ai@1.18.0
  - @tanstack/ai-anthropic@1.5.0
  - @tanstack/openai-base@1.6.1
  - @tanstack/ai-typesafe@1.2.0

## 0.4.2

### Patch Changes

- [#2702](https://github.com/TanStack/ai/pull/2702) [`b476b6d`](https://github.com/TanStack/ai/commit/b476b6db41361f63ccab443b2350d829b6f5d184) - Exclude models that generate images directly from the LLM Gateway and Neon chat model lists and types. For Neon image models, use `neonImage` with an ID from `NEON_IMAGE_MODELS`. Chat models that accept image input or call an image tool remain available.

- [#2105](https://github.com/TanStack/ai/pull/2105) [`58a8848`](https://github.com/TanStack/ai/commit/58a8848d61b92dd5bf09f77b6d40435a825837ad) - The provider clients now build their requests with a client that Kubb generates from the modelschemas OpenAPI document of each provider. Adapter options, results, errors, retries, and headers do not change. Calls that the documents do not describe (file uploads, job status, model lists) still use the hand-written code. `@tanstack/ai-utils` has a new `@tanstack/ai-utils/kubb` entry point with the shared runtime of the generated clients and `sendWith()`, which sends a generated request through a provider's own fetch code.

  `createElevenLabsClient()` takes an optional `fetch`, like the ElevenLabs SDK option of the same name.

  Each request body is now type-checked against the generated OpenAPI types. Groq, Lovable, Neon, and the Vercel AI Gateway type-check those bodies the same way.

  Breaking for `@tanstack/openai-base`: `OpenAIClientLike` takes the generated request body types, so an `OpenAI` or `AzureOpenAI` SDK instance type-checks as the adapter client only while the installed `openai` types agree with the generated ones. Build the client with `createOpenAIClient({ apiKey, baseURL })` instead. `@tanstack/openai-base` also exports the generated body types for speech, transcription, embeddings, image generation, image edit and video.

  `@tanstack/ai-mistral` sends a `json_schema` response format in snake_case on the streaming path, as the API expects. `@tanstack/ai-elevenlabs` sends a string `entityDetection` or `entityRedaction` value in transcription requests, where before it dropped it.

  Cohere (embed), Ollama (chat and embed), World Labs, Ollaya, TypeSafe and Reactor (session token) now send through generated clients too. World Labs no longer carries its own copy of the OpenAPI spec. Bedrock checks its Converse request bodies against the generated types and still sends through the AWS SDK. Muse checks its Chat Completions request against Meta's own generated types. Ollama requests built from adapter config no longer send the `ollama-js` `User-Agent`, and in Node an image string that is a local file path is sent as is, not read from disk.

  Breaking for `@tanstack/ai-fal`: the per-model types (`FalModelInput`, `FalModelOutput`, image sizes and video durations) come from the fal schemas on modelschemas instead of `@fal-ai/client`. Field types follow the live schemas, so some fields change (for example a duration that the API takes as a number). `*_url` and `*_urls` fields still accept a `Blob` for the client to upload.

  The Sora and Grok Imagine video duration tables are generated from the modelschemas video documents, as fal's are. The values do not change. `GROK_VIDEO_DURATIONS` now also lists `grok-imagine-video-1.5-lite` and leaves out `step`, which defaults to 1.

  The media-generation skill tells you to regenerate fal image fields with `pnpm generate:provider-clients`. It says fal video `duration` comes from the activity schemas.

- [#2105](https://github.com/TanStack/ai/pull/2105) [`58a8848`](https://github.com/TanStack/ai/commit/58a8848d61b92dd5bf09f77b6d40435a825837ad) - The `openai` SDK dependency is now `^7.82.1`. Its types agree with the request body types generated from modelschemas, which include the `gif` and `svg` image output formats and `max_tool_calls`.

- [#2727](https://github.com/TanStack/ai/pull/2727) [`b45b624`](https://github.com/TanStack/ai/commit/b45b624152f9560f686fe522c92b33f4af02f2a7) - Update model metadata from LLM Gateway, Neon AI Gateway, OpenRouter, and Vercel AI Gateway

- Updated dependencies [[`527cf12`](https://github.com/TanStack/ai/commit/527cf128cc953e85c1adfb954dd02035a4372ac0), [`4f2ed1c`](https://github.com/TanStack/ai/commit/4f2ed1c6153db2ca3b3b148662633a05169dc7de), [`0bddbb3`](https://github.com/TanStack/ai/commit/0bddbb3747e24731812c0c0e006d1592abdff65a), [`c3ae9e5`](https://github.com/TanStack/ai/commit/c3ae9e5d4eee76212fbb3ca1f55eb8914a6e9478), [`93dab2d`](https://github.com/TanStack/ai/commit/93dab2d8df36b4f544208c27ef54898d357f784d), [`245303c`](https://github.com/TanStack/ai/commit/245303c870a6fc49b6cfa138ec3cd5384b7931cd), [`21decc1`](https://github.com/TanStack/ai/commit/21decc10db5c234cd2bcb84fb1d12212caf66de3), [`c9b68ca`](https://github.com/TanStack/ai/commit/c9b68cafb78348f1098324feb7a62821fb79ff97), [`dd3d00d`](https://github.com/TanStack/ai/commit/dd3d00de9adc3f032874c48d94f5a91e9eb622dc), [`ef271c9`](https://github.com/TanStack/ai/commit/ef271c9ed4a8deea5f8654b71b50dcba0c005c8c), [`f8160b5`](https://github.com/TanStack/ai/commit/f8160b5b7c4dd448c6298bdc193fa2df5b3a5563), [`97125f0`](https://github.com/TanStack/ai/commit/97125f02fa869c9588e65005a3b2ec424bea75ef), [`76c4f52`](https://github.com/TanStack/ai/commit/76c4f524a8ebf20cf6833a69098ccfc18753eef7), [`6a18e9e`](https://github.com/TanStack/ai/commit/6a18e9e32c46b7be43b7fe92e2f56a5378990930), [`acc2a0b`](https://github.com/TanStack/ai/commit/acc2a0b441b7361e1f386d0d918a769d0fb8ddfa), [`97800bb`](https://github.com/TanStack/ai/commit/97800bb0cb951b8674f4d40279ac68d200be7211), [`58a8848`](https://github.com/TanStack/ai/commit/58a8848d61b92dd5bf09f77b6d40435a825837ad), [`b9302a1`](https://github.com/TanStack/ai/commit/b9302a1c2f8b3c06304e5def1a5e87b3964b5d3e), [`da2b8cd`](https://github.com/TanStack/ai/commit/da2b8cd3c1a3b88dd7fc8ab7cf69f03a44c64130), [`da2b8cd`](https://github.com/TanStack/ai/commit/da2b8cd3c1a3b88dd7fc8ab7cf69f03a44c64130), [`46d0819`](https://github.com/TanStack/ai/commit/46d08190890b5193e7df4d4530552a8b87a57570), [`a939c32`](https://github.com/TanStack/ai/commit/a939c32bd4b587d67fabba7722038c40240c026e), [`d870f0a`](https://github.com/TanStack/ai/commit/d870f0ac24947ddd913fe1b7d9c08dd4b948f1be), [`9216e09`](https://github.com/TanStack/ai/commit/9216e09eedb1a58d2ebed1b11b8e382a0547ce88), [`e4085ab`](https://github.com/TanStack/ai/commit/e4085ab5db85e55ba8397d9000ef2cc480e07e23), [`e4085ab`](https://github.com/TanStack/ai/commit/e4085ab5db85e55ba8397d9000ef2cc480e07e23), [`d812491`](https://github.com/TanStack/ai/commit/d81249191bdc808da2d54b7d087dd530816fc50a), [`58a8848`](https://github.com/TanStack/ai/commit/58a8848d61b92dd5bf09f77b6d40435a825837ad), [`a109380`](https://github.com/TanStack/ai/commit/a109380f16ba62453112b683e9de39a043cdc198), [`56293f8`](https://github.com/TanStack/ai/commit/56293f8563ab8ef54eaaef30c9a196a1fb7b52d2), [`0f69074`](https://github.com/TanStack/ai/commit/0f69074a50275719745b8dd2b8f76ce167c13368), [`a0c87c4`](https://github.com/TanStack/ai/commit/a0c87c431f3c8558b4d3f6e087c863b096b93cec), [`d1d6881`](https://github.com/TanStack/ai/commit/d1d6881b7be20f078aa7c0af4a68dfdb0095fa94), [`892ab57`](https://github.com/TanStack/ai/commit/892ab57f87120ac5ebbcb281abe8d772c0297f7c), [`c6f5cec`](https://github.com/TanStack/ai/commit/c6f5cecbc931e1c3e1a0ab49ae9dfcbc91596c4b), [`6d1d821`](https://github.com/TanStack/ai/commit/6d1d821701cd4aa0321490f0aae987c5f19661a4), [`0901c09`](https://github.com/TanStack/ai/commit/0901c09f514c67d50d11a53c7062708b254f6f22), [`28a5f1f`](https://github.com/TanStack/ai/commit/28a5f1ff95ed02f26f035b3ee843604f24574a4f), [`bbcfb12`](https://github.com/TanStack/ai/commit/bbcfb12f1ef3b3b1bf9cae2240c849106604dcf2), [`c5075b9`](https://github.com/TanStack/ai/commit/c5075b9b1423173b9c9be9d1e2881892b5fc3e7b)]:
  - @tanstack/ai@1.17.0
  - @tanstack/ai-utils@1.3.0
  - @tanstack/ai-anthropic@1.4.3
  - @tanstack/openai-base@1.6.0
  - @tanstack/ai-typesafe@1.1.1

## 0.4.1

### Patch Changes

- [#2610](https://github.com/TanStack/ai/pull/2610) [`f68cbf4`](https://github.com/TanStack/ai/commit/f68cbf4dd79e34748d6807341d0eaba604655160) - Update model metadata from modelschemas

- Updated dependencies [[`990cd94`](https://github.com/TanStack/ai/commit/990cd947996579127117f027d4e0e8c4dbb3873c), [`8dd05d3`](https://github.com/TanStack/ai/commit/8dd05d3623f974cbdb33b5b64ab200604ce7d5c6), [`f68cbf4`](https://github.com/TanStack/ai/commit/f68cbf4dd79e34748d6807341d0eaba604655160)]:
  - @tanstack/openai-base@1.5.0
  - @tanstack/ai-anthropic@1.4.2

## 0.4.0

### Minor Changes

- [#2502](https://github.com/TanStack/ai/pull/2502) [`ba007fa`](https://github.com/TanStack/ai/commit/ba007fa84b9b13173647ccf1122b284f19e00b5c) - Add `neonImage` for Gemini image models and `neonDecider` for Jev and OpenJev. Both use the same Neon credentials as chat.

### Patch Changes

- [#2072](https://github.com/TanStack/ai/pull/2072) [`aebd902`](https://github.com/TanStack/ai/commit/aebd9025f7290d1a4d8ee7e911590b668e20fbff) - Update model metadata from modelschemas and the gateway catalogs

- Updated dependencies [[`c5a31eb`](https://github.com/TanStack/ai/commit/c5a31eb62f51c368fdc9d609f49dbf97c20f26a5), [`33cdfd7`](https://github.com/TanStack/ai/commit/33cdfd7dc87d59e9537e84d8cdafb26d8419874d), [`687aabc`](https://github.com/TanStack/ai/commit/687aabc24e30c579713f13cdb178db95428e5667), [`7b7dc89`](https://github.com/TanStack/ai/commit/7b7dc892865191c21f3b80a1e5b404ba2addb987), [`b8ddd1c`](https://github.com/TanStack/ai/commit/b8ddd1ca462f82502c6288fed6bc211cf558d271), [`f27a6aa`](https://github.com/TanStack/ai/commit/f27a6aa1c61ded102549fc0544aa7871ec62dc53), [`b835085`](https://github.com/TanStack/ai/commit/b8350856d7961f311ff0f1a43c6f7d4fe457663e), [`3945afb`](https://github.com/TanStack/ai/commit/3945afb323664ba6676d8a022eda15b8280c0c47), [`780ec8e`](https://github.com/TanStack/ai/commit/780ec8e53b37a8d9215f2b93fefaba06cfea0b98), [`07d1db3`](https://github.com/TanStack/ai/commit/07d1db332b04e271e04364874f5cb36a705f0418), [`19912ac`](https://github.com/TanStack/ai/commit/19912aca1df5006c0c12afcd2d32fb3af9ff3502), [`95ebe3d`](https://github.com/TanStack/ai/commit/95ebe3d19a4ccc3567c04e40aee34decff0877d0), [`ab9f96c`](https://github.com/TanStack/ai/commit/ab9f96cd90fae45c73e7de369284f7a233530ee3), [`5e45218`](https://github.com/TanStack/ai/commit/5e4521811d21c4a02d982d7ce57dac7788859092), [`1601fcd`](https://github.com/TanStack/ai/commit/1601fcd6a8e1bd7fcc0ea98b448852f2c645dae4), [`a790166`](https://github.com/TanStack/ai/commit/a790166e0fe7f9d702afad95cb3de5c9dc2e7b4d), [`179b6da`](https://github.com/TanStack/ai/commit/179b6dabe8c92371405c292de648585d89fb2dfb), [`d808481`](https://github.com/TanStack/ai/commit/d808481896f7fc5e5dfc2bceaaf26328bfe9292e), [`a555ae8`](https://github.com/TanStack/ai/commit/a555ae87c5b9aa80bee92520f7f452a4da0b9bee), [`5ea87a0`](https://github.com/TanStack/ai/commit/5ea87a0dd20ca99a089d9833ff0d22541d7e7038), [`40f3c67`](https://github.com/TanStack/ai/commit/40f3c6711133a30fe55bbd265075c12624584085), [`a244a07`](https://github.com/TanStack/ai/commit/a244a0763c606a3bcf2be31bcecbf08222a7fb1f), [`aebd902`](https://github.com/TanStack/ai/commit/aebd9025f7290d1a4d8ee7e911590b668e20fbff), [`60440e0`](https://github.com/TanStack/ai/commit/60440e01eaf52ad00d01cd7af8b7411bb05c3f31), [`8b40380`](https://github.com/TanStack/ai/commit/8b40380cbfc709d94587e2594dbab5cfacd4ca26)]:
  - @tanstack/ai@1.15.0
  - @tanstack/openai-base@1.4.0
  - @tanstack/ai-anthropic@1.4.1
  - @tanstack/ai-utils@1.2.0
  - @tanstack/ai-typesafe@1.1.0

## 0.3.0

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

- Updated dependencies [[`afed460`](https://github.com/TanStack/ai/commit/afed460573b0e9a2d3672bbe777ed5ec6c28b6fc), [`848ab21`](https://github.com/TanStack/ai/commit/848ab2166dbca4fd1013847d68bd254f7e767d04), [`82e6d2d`](https://github.com/TanStack/ai/commit/82e6d2d6d2a9043c9629418819532632e529366b), [`afed460`](https://github.com/TanStack/ai/commit/afed460573b0e9a2d3672bbe777ed5ec6c28b6fc), [`a88ee8d`](https://github.com/TanStack/ai/commit/a88ee8d963aa3693064282b2d7e19640472b484c), [`7ba3926`](https://github.com/TanStack/ai/commit/7ba3926652519bc0e1ea74e660ef7d0a0d6a37a6), [`7aacd3f`](https://github.com/TanStack/ai/commit/7aacd3fd0b24fb584d52fdf925c92faaef98ab87), [`1c55fd5`](https://github.com/TanStack/ai/commit/1c55fd51d2fcafb84f59295736bc42f6d2353868), [`2d89b06`](https://github.com/TanStack/ai/commit/2d89b062d92a3eef44406c015bf6d0ff2b47e6a4), [`a7501eb`](https://github.com/TanStack/ai/commit/a7501eb0a2223b079076bd106c257803742b0e6c), [`1c55fd5`](https://github.com/TanStack/ai/commit/1c55fd51d2fcafb84f59295736bc42f6d2353868)]:
  - @tanstack/ai@1.12.0
  - @tanstack/ai-anthropic@1.3.0
  - @tanstack/openai-base@1.2.0

## 0.2.2

### Patch Changes

- [#2055](https://github.com/TanStack/ai/pull/2055) [`af23e5d`](https://github.com/TanStack/ai/commit/af23e5d12042a989ed8a931207f05992b8a81279) - Update model metadata from OpenRouter API

## 0.2.1

### Patch Changes

- [#1973](https://github.com/TanStack/ai/pull/1973) [`374fb69`](https://github.com/TanStack/ai/commit/374fb69a534de7e200421056acf3a677fd833bce) - The adapters now call the provider HTTP API with `fetch` and do not create the `openai` SDK client. At runtime they load only small SDK modules, for example the error classes from `openai/core/error`. With a bundler that splits chunks, the startup bundle is smaller. A single-file bundle can be a little larger, because a few rare options still load the full SDK on first use. Errors keep the same classes and fields.

- [#1895](https://github.com/TanStack/ai/pull/1895) [`e024981`](https://github.com/TanStack/ai/commit/e024981ed2c0481c506595dae1280a94a7fba2e4) - Update model metadata from OpenRouter API

- Updated dependencies [[`1f777da`](https://github.com/TanStack/ai/commit/1f777da51534bde12c9af3efd6c73855836ee7d7), [`48cbc66`](https://github.com/TanStack/ai/commit/48cbc66d677896e75d242e9c52be67f7da259fd9), [`374fb69`](https://github.com/TanStack/ai/commit/374fb69a534de7e200421056acf3a677fd833bce), [`374fb69`](https://github.com/TanStack/ai/commit/374fb69a534de7e200421056acf3a677fd833bce), [`374fb69`](https://github.com/TanStack/ai/commit/374fb69a534de7e200421056acf3a677fd833bce)]:
  - @tanstack/ai-anthropic@1.1.1
  - @tanstack/ai@1.2.0
  - @tanstack/ai-utils@1.1.0
  - @tanstack/openai-base@1.0.2

## 0.2.0

### Minor Changes

- [#1977](https://github.com/TanStack/ai/pull/1977) [`9ac67f3`](https://github.com/TanStack/ai/commit/9ac67f3acbcecee88714503b205d602560fdc8c6) - Forward the new optional embedding `abortSignal` to the embeddings request.

### Patch Changes

- Updated dependencies [[`9ac67f3`](https://github.com/TanStack/ai/commit/9ac67f3acbcecee88714503b205d602560fdc8c6), [`9ac67f3`](https://github.com/TanStack/ai/commit/9ac67f3acbcecee88714503b205d602560fdc8c6), [`9ac67f3`](https://github.com/TanStack/ai/commit/9ac67f3acbcecee88714503b205d602560fdc8c6), [`e17cae7`](https://github.com/TanStack/ai/commit/e17cae7aa40ce5ebe0e78496931d49c793bdaf41), [`d6ead13`](https://github.com/TanStack/ai/commit/d6ead13def85f91782e20d6c1b8755fdf1c836c2), [`450950d`](https://github.com/TanStack/ai/commit/450950da860d58047c654c1497ddb48d651f9076), [`07d2e42`](https://github.com/TanStack/ai/commit/07d2e429c456a31d35748fecf7d8f8c0795eff31), [`13b1ca9`](https://github.com/TanStack/ai/commit/13b1ca918a0ac36761db2a6226973c5330d4221d), [`e17cae7`](https://github.com/TanStack/ai/commit/e17cae7aa40ce5ebe0e78496931d49c793bdaf41), [`940c402`](https://github.com/TanStack/ai/commit/940c402d8ca5220e3202326e03cc1f64654572a3), [`09dde65`](https://github.com/TanStack/ai/commit/09dde65b9fdcc312fd0459c98328c23abd1406cb)]:
  - @tanstack/ai@1.1.0
  - @tanstack/ai-anthropic@1.1.0
  - @tanstack/ai-utils@1.0.1
  - @tanstack/openai-base@1.0.1

## 0.1.0

### Minor Changes

- [#1851](https://github.com/TanStack/ai/pull/1851) [`f7e7cce`](https://github.com/TanStack/ai/commit/f7e7cce8f2d543a7480b626b7985417e054bfd8d) - Add `@tanstack/ai-neon` for the Neon AI Gateway: `neonText` sends Claude to the Anthropic Messages route, codex and `*-pro` models to the Responses route, and every other model to Chat Completions, with `neonEmbedding` and `neonSummarize`. `@tanstack/openai-base` gets a `streamOptions(model)` hook, so a Chat Completions backend that rejects `stream_options` can leave it out.

### Patch Changes

- Updated dependencies [[`fcbd199`](https://github.com/TanStack/ai/commit/fcbd199a66b553acef0b81bc76c4b4acd7fde6a9), [`39c1c79`](https://github.com/TanStack/ai/commit/39c1c79dc9b6c21329f659d9b4ba6968e9496983), [`ec9023e`](https://github.com/TanStack/ai/commit/ec9023e9be665fbd0ffea3e639280c2216edc16c), [`9f1bdd6`](https://github.com/TanStack/ai/commit/9f1bdd61b4df1d16c23a6ce300fa0424ab824d6a), [`959f43e`](https://github.com/TanStack/ai/commit/959f43e4b11112f2c097f642bdec34d8d0f83e27), [`39c1c79`](https://github.com/TanStack/ai/commit/39c1c79dc9b6c21329f659d9b4ba6968e9496983), [`fa2a291`](https://github.com/TanStack/ai/commit/fa2a291f5526f6dec9a91fe5b71de15dfaf59ec7), [`f7e7cce`](https://github.com/TanStack/ai/commit/f7e7cce8f2d543a7480b626b7985417e054bfd8d), [`028f30f`](https://github.com/TanStack/ai/commit/028f30f948181188f00fa33d3ed423b86e47774e), [`7a0a48b`](https://github.com/TanStack/ai/commit/7a0a48bac8b531a90e768c87cb645da2fc8d3f31), [`468063c`](https://github.com/TanStack/ai/commit/468063c07cd904be97b154b415163c23510834b2), [`36eab88`](https://github.com/TanStack/ai/commit/36eab8835f2e7718b2d52a2c0e6e5797830041c7), [`fe83aa0`](https://github.com/TanStack/ai/commit/fe83aa05fe2346c50693664d4a4896d4fc1fea5a), [`85204ea`](https://github.com/TanStack/ai/commit/85204eaf1a02ec4bbebc9f8390233221a81bc21c), [`781a3a8`](https://github.com/TanStack/ai/commit/781a3a82c870e246deff23c7aca32094e9aaaf2f), [`39abb7e`](https://github.com/TanStack/ai/commit/39abb7ed172b4357bc04a39fc6cf7c3577f77cf3), [`f1b3f65`](https://github.com/TanStack/ai/commit/f1b3f65a59fb75116bd52abbb162cab8c763d10e), [`49dbcf9`](https://github.com/TanStack/ai/commit/49dbcf92e80f20b98707d800dcf30e90b2e20d32)]:
  - @tanstack/ai@1.0.0
  - @tanstack/ai-utils@1.0.0
  - @tanstack/ai-anthropic@1.0.0
  - @tanstack/openai-base@1.0.0
