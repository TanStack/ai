---
title: SparkRay
id: sparkray-adapter
order: 3
description: "Connect TanStack AI to SparkRay's OpenAI-compatible chat models with streaming, structured outputs, tool calling, and free pre-flight USD task quotes."
keywords:
  - tanstack ai
  - sparkray
  - multi-provider
  - openai-compatible
  - multimodal
  - community adapter
---

[`@sparkray/tanstack-ai`](https://github.com/sparkray-ai/sparkray-tanstack-ai) connects TanStack AI's `chat()` to [SparkRay](https://sparkray.ai)'s OpenAI-compatible Chat Completions endpoint (`https://api.sparkray.ai/v1`), with direct pay-as-you-go USD metering across multiple model families and free pre-flight USD task quotes. SparkRay maintains it.

## 1. Install

<!-- ::start:tabs variant="package-manager" mode="install" -->

react: @sparkray/tanstack-ai @tanstack/ai
vue: @sparkray/tanstack-ai @tanstack/ai
solid: @sparkray/tanstack-ai @tanstack/ai
svelte: @sparkray/tanstack-ai @tanstack/ai
preact: @sparkray/tanstack-ai @tanstack/ai
angular: @sparkray/tanstack-ai @tanstack/ai
vanilla: @sparkray/tanstack-ai @tanstack/ai
octane: @sparkray/tanstack-ai @tanstack/ai

<!-- ::end:tabs -->

## 2. Set the API key

1. Create an API key (`sk-sr-...`) in the [SparkRay console](https://sparkray.ai/console/keys).
2. Add it to your server environment:

```bash
export SPARKRAY_API_KEY=sk-sr-...
```

`sparkrayText()` reads `SPARKRAY_API_KEY` automatically.

## 3. Stream a chat

```ts
import { chat } from '@tanstack/ai'
import { sparkrayText } from '@sparkray/tanstack-ai'

export async function runChat() {
  const stream = chat({
    adapter: sparkrayText('anthropic/claude-sonnet-5.6/chat'),
    threadId: 'thread-1',
    messages: [
      {
        role: 'user',
        content: 'Summarize the benefits of unified API routing.',
      },
    ],
  })

  for await (const chunk of stream) {
    if (chunk.type === 'TEXT_MESSAGE_CONTENT') {
      process.stdout.write(chunk.delta)
    }
  }
}
```

To stream responses to a UI, return the stream from a server route and connect with `useChat`. See [Streaming](../chat/streaming).

## Explicit API key and custom base URL

Use `createSparkRayChat()` when passing an API key directly (for example, per-request keys or a custom base URL):

```ts
import { createSparkRayChat } from '@sparkray/tanstack-ai'

export const adapter = createSparkRayChat(
  'openai/gpt-6.2-sol/chat',
  process.env.SPARKRAY_API_KEY!,
  {
    baseURL: 'https://api.sparkray.ai/v1',
  },
)
```

`SparkRayChatModelId` provides autocomplete for common catalog IDs (such as `anthropic/claude-sonnet-5.6/chat`, `openai/gpt-6.2-sol/chat`, `google/gemini-3.8-flash/chat`, `deepseek/v4.1-flash/chat`, and `xai/grok-4.7/chat`) while accepting any live model ID string from the [SparkRay model catalog](https://sparkray.ai/models).

## Pre-flight USD task quotes

Call `quoteSparkRayTask()` (`POST /v1/tasks/quote`) to retrieve a free USD cost estimate before submitting a paid media generation task:

```ts
import { quoteSparkRayTask } from '@sparkray/tanstack-ai'

export async function checkQuote() {
  const quote = await quoteSparkRayTask({
    model: 'alibaba/z-image-turbo/text-to-image',
    input: { prompt: 'Architectural graphite studio lamp' },
  })

  console.log(quote.currency, quote.estimatedCost, quote.maxCharge)
}
```

## Options

| Option | Default | What it does |
| --- | --- | --- |
| `apiKey` | `process.env.SPARKRAY_API_KEY` | SparkRay API key (`sk-sr-...`). Passed as the second argument to `createSparkRayChat()` or inside `SparkRayTextConfig`. |
| `baseURL` | `'https://api.sparkray.ai/v1'` | Base URL for OpenAI-compatible chat and quote requests. |
| `fetch` | `globalThis.fetch` | Custom `fetch` implementation for middleware or testing. |
| `strictFallbackWarning` | `undefined` | Inherited from `OpenAIBaseTextAdapterOptions` (`@tanstack/openai-base`). |

## Resources

- [GitHub Repository](https://github.com/sparkray-ai/sparkray-tanstack-ai)
- [NPM Package](https://www.npmjs.com/package/@sparkray/tanstack-ai)
- [SparkRay OpenAI-Compatible API Docs](https://sparkray.ai/docs/openai-compatible)
- [SparkRay Model Catalog](https://sparkray.ai/models)
