---
'@tanstack/ai': minor
'@tanstack/ai-acp': minor
'@tanstack/ai-anthropic': minor
'@tanstack/ai-bedrock': minor
'@tanstack/ai-byteplus': minor
'@tanstack/ai-cartesia': minor
'@tanstack/ai-claude-code': minor
'@tanstack/ai-cloudflare': minor
'@tanstack/ai-codex': minor
'@tanstack/ai-cohere': minor
'@tanstack/ai-elevenlabs': minor
'@tanstack/ai-fal': minor
'@tanstack/ai-gemini': minor
'@tanstack/ai-grok': minor
'@tanstack/ai-grok-build': minor
'@tanstack/ai-groq': minor
'@tanstack/ai-llmgateway': minor
'@tanstack/ai-lovable': minor
'@tanstack/ai-meshy': minor
'@tanstack/ai-mistral': minor
'@tanstack/ai-muse': minor
'@tanstack/ai-neon': minor
'@tanstack/ai-ollama': minor
'@tanstack/ai-ollaya': minor
'@tanstack/ai-openai': minor
'@tanstack/ai-opencode': minor
'@tanstack/ai-openrouter': minor
'@tanstack/ai-tripo': minor
'@tanstack/ai-typesafe': minor
'@tanstack/ai-uthana': minor
'@tanstack/ai-vercel-gateway': minor
'@tanstack/ai-vertex': minor
'@tanstack/ai-worldlabs': minor
'@tanstack/openai-base': minor
---

Every first-party adapter takes `defaultModelOptions`, of every kind: text, embedding, image, speech, transcription, audio, voice, video, live video, 3D model, 3D motion, world, rerank, summarize, and evaluate. Reactor, and the Gemini and OpenRouter evaluate adapters, have no model options to send, so they do not take it. Each activity (`chat()`, `embed()`, `generateImage()`, `generateSpeech()`, and the others) merges them under the `modelOptions` of each call, one level deep. A key that the call sets replaces the default key in full. A call key set to `undefined` keeps the default. The middleware, the devtools events or logs, and the adapter all get the merged value.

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
