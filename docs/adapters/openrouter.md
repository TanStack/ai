---
title: OpenRouter Adapter
id: openrouter-adapter
description: "Use 300+ models from OpenAI, Anthropic, Google, Meta, Mistral, and more in TanStack AI with one OpenRouter API key."
keywords:
  - tanstack ai
  - openrouter
  - multi-provider
  - unified api
  - llm gateway
  - 300 models
  - adapter
  - evaluate
  - jev
---

`openRouterText` calls 300+ models from OpenAI, Anthropic, Google, Meta, Mistral, and others with one API key.

## 1. Install

<!-- ::start:tabs variant="package-manager" mode="install" -->

react: @tanstack/ai-openrouter
vue: @tanstack/ai-openrouter
solid: @tanstack/ai-openrouter
svelte: @tanstack/ai-openrouter
preact: @tanstack/ai-openrouter
angular: @tanstack/ai-openrouter
vanilla: @tanstack/ai-openrouter
octane: @tanstack/ai-openrouter

<!-- ::end:tabs -->

## 2. Set the API key

Put the key in the environment of your server:

```bash
OPENROUTER_API_KEY=sk-or-...
```

`openRouterText` and the other short factories read `OPENROUTER_API_KEY`. To pass the key in code, use the `create*` factory of the same adapter:

```typescript
import { createOpenRouterText } from "@tanstack/ai-openrouter";

const adapter = createOpenRouterText("openai/gpt-6.1-sol", process.env.OPENROUTER_API_KEY!);
```

## Text embeddings

Call `embed()` with `openRouterEmbedding()` on your server to generate text vectors:

```typescript
import { embed } from "@tanstack/ai";
import { openRouterEmbedding } from "@tanstack/ai-openrouter";

const result = await embed({
  adapter: openRouterEmbedding("openai/text-embedding-3-small"),
  input: ["a red guitar", "a blue drum kit"],
  dimensions: 512,
  modelOptions: {
    provider: { order: ["OpenAI"], allowFallbacks: false },
  },
});

console.log(result.embeddings[0]?.vector);
console.log(result.usage?.cost);
```

The factory reads `OPENROUTER_API_KEY`. To pass a key explicitly, use `createOpenRouterEmbedding(model, apiKey)`:

```typescript
import { createOpenRouterEmbedding } from "@tanstack/ai-openrouter";

const apiKey = process.env.MY_OPENROUTER_API_KEY;
if (!apiKey) throw new Error("MY_OPENROUTER_API_KEY is required");
const adapter = createOpenRouterEmbedding("openai/text-embedding-3-small", apiKey);
```

- Known model ids autocomplete. Any other embedding model id is accepted.
- Free models include `nvidia/nemotron-3.5-embed-1b:free`. Availability and rate limits depend on OpenRouter.
- `dimensions` depends on the model and provider. Provider routing uses the SDK's camelCase fields.
- `modelOptions.inputType` and `modelOptions.user` are forwarded when set.
- Inputs are text only. Vectors use float encoding and keep input order. Cost includes zero when returned by OpenRouter.

Check the [OpenRouter embedding catalog](https://openrouter.ai/models?output_modalities=embeddings) for availability. See [Embeddings](../embeddings) for cancellation and the result format.

## 3. Stream a chat from the server

```typescript
import {
  chat,
  chatParamsFromRequest,
  toServerSentEventsResponse,
} from "@tanstack/ai";
import { openRouterText } from "@tanstack/ai-openrouter";

export async function POST(request: Request) {
  const { messages, threadId, runId } = await chatParamsFromRequest(request);

  const stream = chat({
    adapter: openRouterText("openai/gpt-6.1-sol"),
    messages,
    threadId,
    runId,
  });

  return toServerSentEventsResponse(stream);
}
```

To use a different model, change the id. Ids have the shape `provider/model-name`, for example `anthropic/claude-sonnet-5.5` or `google/gemini-3.1-pro-preview`.

## 4. Render the chat

The client is the same for every provider. Point `useChat` at your route:

```tsx
import { useState } from "react";
import { useChat, fetchServerSentEvents } from "@tanstack/ai-react";

export function Chat() {
  const [input, setInput] = useState("");
  const { messages, sendMessage } = useChat({
    connection: fetchServerSentEvents("/api/chat"),
    threadId: "support-chat",
  });

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        sendMessage(input);
        setInput("");
      }}
    >
      {messages.map((message) => (
        <p key={message.id}>
          {message.parts
            .map((part) => (part.type === "text" ? part.content : ""))
            .join("")}
        </p>
      ))}
      <input value={input} onChange={(event) => setInput(event.target.value)} />
    </form>
  );
}
```

For Vue, Solid, Svelte, Angular, and the other frameworks, see [Quick Start](../getting-started/quick-start#3-render-the-chat).

You now have a streaming chat on OpenRouter. [Tools](../tools/tools) and [Structured Outputs](../structured-outputs/overview) work the same as with every adapter.

## Model routing

A model can be down, or slow on one provider. Give OpenRouter a fallback list in `models`. When the primary model is not available, OpenRouter tries the models in order:

```typescript
import { chat } from "@tanstack/ai";
import { openRouterText } from "@tanstack/ai-openrouter";

const stream = chat({
  adapter: openRouterText("openrouter/auto"),
  messages: [{ role: "user", content: "Hello!" }],
  threadId: "thread-1",
  modelOptions: {
    models: [
      "openai/gpt-6.1-sol",
      "anthropic/claude-sonnet-5.5",
      "google/gemini-3.1-pro-preview",
    ],
  },
});
```

To pick which upstream providers serve a model, set `modelOptions.provider`:

```typescript
import { chat } from "@tanstack/ai";
import { openRouterText } from "@tanstack/ai-openrouter";

const stream = chat({
  adapter: openRouterText("meta-llama/llama-4-maverick"),
  messages: [{ role: "user", content: "Hello!" }],
  threadId: "thread-1",
  modelOptions: {
    provider: {
      order: ["groq", "together"], // provider slugs, in priority order
      allowFallbacks: false, // fail instead of routing elsewhere
    },
  },
});
```

### Route every call the same way

Pass `defaultModelOptions` to the adapter. Every `chat()` call with this adapter sends them. This adapter asks OpenRouter for the provider with the lowest latency:

```typescript group=default-model-options
import { chat } from "@tanstack/ai";
import { openRouterText } from "@tanstack/ai-openrouter";

const adapter = openRouterText("openai/gpt-6.1-sol", {
  defaultModelOptions: {
    provider: { sort: "latency", preferredMaxLatency: { p90: 2.5 } },
  },
});

const stream = chat({
  adapter,
  messages: [{ role: "user", content: "Hello!" }],
  threadId: "thread-1",
});
```

A call can still set its own `modelOptions`. A key that the call sets replaces the default key in full. This call sends `provider: { only: ["openai"] }`, with no `sort`:

```typescript group=default-model-options
const fromOpenAI = chat({
  adapter,
  messages: [{ role: "user", content: "Hello!" }],
  threadId: "thread-2",
  modelOptions: { provider: { only: ["openai"] } },
});
```

`openRouterResponsesText()` takes the same `defaultModelOptions` option.

For all the `provider` fields, model variants such as `:free`, and plugins, see [OpenRouter: Advanced](./openrouter-advanced#provider-preferences).

## Provider tools

OpenRouter runs web search and web fetch for any chat model. Import the tools from `@tanstack/ai-openrouter/tools`:

```typescript
import { chat } from "@tanstack/ai";
import { openRouterText } from "@tanstack/ai-openrouter";
import { webSearchTool } from "@tanstack/ai-openrouter/tools";

const stream = chat({
  adapter: openRouterText("openai/gpt-6.1-sol"),
  messages: [{ role: "user", content: "What's new in AI this week?" }],
  threadId: "thread-1",
  tools: [
    webSearchTool({
      engine: "exa",
      maxResults: 5,
      allowedDomains: ["arxiv.org", "openai.com"],
    }),
  ],
});
```

- `webSearchTool`: search the web.
- `webFetchTool`: read the full page at a URL that the model picks.

Both work on all OpenRouter chat models. For every option of each tool, see [OpenRouter: Advanced](./openrouter-advanced#provider-tools). For how provider tools compare across adapters, see [Provider Tools](../tools/provider-tools.md#which-models-support-which-tools).

## Tools and structured output together

You can pass `tools` and `outputSchema` on one `chat()` call. On some models, OpenRouter returns the typed object in the same streaming request. Then no second call is necessary.

This happens only when every model that can get the request is in `OPENROUTER_COMBINED_TOOLS_AND_SCHEMA_MODELS`. To check a model before you send:

```typescript
import { OPENROUTER_COMBINED_TOOLS_AND_SCHEMA_MODELS } from "@tanstack/ai-openrouter/model-meta";

console.log(OPENROUTER_COMBINED_TOOLS_AND_SCHEMA_MODELS.has("openai/gpt-6.1-sol")); // true
```

For the full server and client code and the rules of the set, see [OpenRouter: Advanced](./openrouter-advanced#tools-and-structured-output-in-one-call).

## Images

```typescript
import { generateImage } from "@tanstack/ai";
import { openRouterImage } from "@tanstack/ai-openrouter";

const result = await generateImage({
  adapter: openRouterImage("google/gemini-nano-banana-2.1"),
  prompt: "A watercolor lighthouse at dusk",
  threadId: "thread-1",
  size: "1344x768", // sent as image_config.aspect_ratio ("16:9")
  modelOptions: {
    image_size: "2K", // resolution (Gemini models)
  },
});

console.log(result.images);
```

- You get one image for each request. `numberOfImages` more than 1 throws an error.
- `size` takes one of ten `WIDTHxHEIGHT` values. Other values throw an error that lists the valid sizes.
- The prompt can mix text and image parts, for image-to-image work. `modelOptions.strength` sets how much the input image controls the result, on models that support it.

For a React and TanStack Start walkthrough with `useGenerateImage`, see [Generate Image](../tutorials/generate-image). See also [Image Generation](../media/image-generation).

## Video

`openRouterVideo` makes videos with Seedance, Veo 3.1, Wan, Kling, and more, through the async video API of OpenRouter (`POST /api/v1/videos`). For the full server and client code, see [OpenRouter: Advanced](./openrouter-advanced#video-generation).

## Reranking

`openRouterRerank` puts documents in order of how well they match a query:

```typescript
import { rerank } from "@tanstack/ai";
import { openRouterRerank } from "@tanstack/ai-openrouter";

const { rerankedDocuments } = await rerank({
  adapter: openRouterRerank("cohere/rerank-4-pro"),
  query: "talk about rain",
  documents: ["sunny day at the beach", "rainy afternoon in the city"],
  topN: 2,
});

console.log(rerankedDocuments[0]); // "rainy afternoon in the city"
```

Any rerank model on OpenRouter works. Known ids: `cohere/rerank-v3.5`, `cohere/rerank-4-fast`, `cohere/rerank-4-pro`, `nvidia/llama-nemotron-rerank-vl-1b-v2`. See the [Reranking guide](../rerank/rerank).

## Evaluate

Sometimes you need an answer that your code can branch on, not chat text. Use `openRouterDecider` with `decide()` to ask typed questions about one shared `state`. The adapter calls TypeSafe Jev through `POST /api/alpha/decisions`:

```typescript
import { decide, choice, score, boolean } from "@tanstack/ai";
import { openRouterDecider } from "@tanstack/ai-openrouter";

const ticket = {
  subject: "Charged twice for the same invoice",
  body: "Please refund the extra payment.",
};

const result = await decide({
  adapter: openRouterDecider("~typesafe/jev-latest"),
  state: ticket,
  questions: {
    queue: choice({
      instructions: "Which team should handle this ticket?",
      options: {
        billing: "Payments, invoices, refunds",
        tech: "Bugs, outages, integrations",
        sales: "Pricing, upgrades, new accounts",
      },
    }),
    urgency: score({
      instructions: "How urgent is this ticket?",
      levels: ["low", "medium", "high"],
    }),
    refund: boolean({
      instructions: "Is the customer asking for a refund?",
    }),
  },
});

console.log(result.queue.value);
console.log(result.queue.probability);
console.log(result.queue.confidence);
console.log(result.meta.usage);
```

- `result.meta.usage.cost`: the cost of the request, to bill per request.
- `result.meta.id`: the id to look the request up later with `GET /api/v1/generation?id=`.
- `result.meta.provider`: the upstream provider that served the request.

Known ids: `~typesafe/jev-latest`, `typesafe/jev-1.13`, `typesafe/jev-1.13.0`. See the [Evaluate guide](../evaluate/evaluate).

When OpenRouter sends an error response, the thrown error has the HTTP status code in `status`. A rate limit (429) needs a retry, but a bad key (401) does not:

```typescript
import { decide, boolean } from "@tanstack/ai";
import { openRouterDecider } from "@tanstack/ai-openrouter";

try {
  await decide({
    adapter: openRouterDecider("~typesafe/jev-latest"),
    state: { body: "Please refund the extra payment." },
    questions: {
      refund: boolean({ instructions: "Is the customer asking for a refund?" }),
    },
  });
} catch (error) {
  if (error instanceof Error && "status" in error && error.status === 429) {
    // Rate limited. Wait, then call decide() again.
  }
}
```

## Summarization

```typescript
import { summarize } from "@tanstack/ai";
import { openRouterSummarize } from "@tanstack/ai-openrouter";

const result = await summarize({
  adapter: openRouterSummarize("google/gemini-3.8-flash"),
  text: "Your long text to summarize...",
  threadId: "thread-1",
  maxLength: 100,
  style: "concise", // "concise" | "bullet-points" | "paragraph"
});

console.log(result.summary);
```

## Cost tracking

OpenRouter reports the real cost of each request. The adapter puts it on the last `RUN_FINISHED` event as `usage.cost`, with the breakdown in `usage.costDetails`. This cost includes routing, fallback providers, BYOK, and cached-token prices. See [Cost tracking](./openrouter-advanced#cost-tracking) for a sample.

## Sign in with OpenRouter (BYOK)

Your users can sign in with their own OpenRouter account. Then the requests use their key and their credit. The helpers are in `@tanstack/ai-openrouter/pkce`. For the browser and the CLI flows, see [OpenRouter: Advanced](./openrouter-advanced#sign-in-with-openrouter-byok).

## Models and options

### Model options

Provider options go in `modelOptions`. This includes sampling options such as `temperature` and `maxCompletionTokens` (the token limit of the chat adapter). The type only allows the options that the selected model supports. For example, Claude Sonnet 5.5 does not take `temperature` or `topP`, so they are type errors for that model:

```typescript
import { chat } from "@tanstack/ai";
import { openRouterText } from "@tanstack/ai-openrouter";

const stream = chat({
  adapter: openRouterText("anthropic/claude-sonnet-5.5"),
  messages: [{ role: "user", content: "Hello!" }],
  threadId: "thread-1",
  modelOptions: {
    maxCompletionTokens: 1024,
    stop: ["END"],
  },
});
```

The option names are the camelCase names of the OpenRouter SDK. Sampling options do not go at the root of `chat()`. See [Moving Sampling Options into modelOptions](../migration/sampling-options-to-model-options).

### Reasoning

Set `reasoning` on `chat()`. OpenRouter gets it as `reasoning.effort`:

```typescript
import { chat } from "@tanstack/ai";
import { openRouterText } from "@tanstack/ai-openrouter";

const stream = chat({
  adapter: openRouterText("anthropic/claude-opus-5.5"),
  messages: [{ role: "user", content: "Hello!" }],
  threadId: "thread-1",
  reasoning: "high",
});
```

- `off` sends `effort: "none"`.
- `openRouterText` takes no `budgetTokens`. `openRouterResponsesText` sends `budgetTokens` as `reasoning.maxTokens`, and adds `summary: "auto"` so that the thinking text streams.
- The types know the levels of each model. Your editor shows them when you type `reasoning`.

After a tool call, `openRouterText` sends the reasoning of the model back with the tool result. The next request must use the same model and the same `variant`. It keeps structured reasoning in order, with its signatures and encrypted data. A `~` alias such as `~anthropic/claude-haiku-latest` sends its reasoning back too.

The adapter does not send the reasoning back in these cases:

- A different model served the response, for example a fallback model. For a `~` alias, this means a model from a different vendor.
- The model is `openrouter/auto`. The router can select a different model for each request.
- A reasoning block is unknown or malformed. If the block arrives in a stream, the adapter writes a warning to the log.
- The reasoning arrives after the last tool call starts. The adapter sends only the earlier reasoning and writes a warning to the log.

See [Reasoning](../chat/reasoning).

### Models

Model ids have the shape `provider/model-name`:

```text
openai/gpt-6.1-sol
anthropic/claude-sonnet-5.5
google/gemini-3.1-pro-preview
meta-llama/llama-4-maverick
deepseek/deepseek-v4-pro
```

See the full list at [openrouter.ai/models](https://openrouter.ai/models). The package exports the known ids:

- `@tanstack/ai-openrouter/model-meta`: `OPENROUTER_CHAT_MODELS`, `OPENROUTER_IMAGE_MODELS`, `OPENROUTER_VIDEO_MODELS`.
- `@tanstack/ai-openrouter`: `OPENROUTER_RERANK_MODELS`, `OPENROUTER_EVALUATE_MODELS`.

`adapter.inputModalities` lists the input kinds of the selected model. It is `undefined` for a model that this package does not know. See [Check what a model accepts](../advanced/extend-adapter#check-what-a-model-accepts).

## Advanced

These topics are on [OpenRouter: Advanced](./openrouter-advanced):

- Configuration: base URL, app attribution headers, and `wrapFetch`.
- Retries for rate limits, and for an error in the stream.
- The Responses adapter (`openRouterResponsesText`, beta).
- Provider preferences, model variants, plugins, and session metadata.
- Prompt caching and JSON mode.
- Tools and structured output in one call, with the full code.
- `webFetchTool`, cost tracking, video generation, and Sign in with OpenRouter.
- The API reference.

## Transcribe audio

Call `generateTranscription()` with `openRouterTranscription()` to transcribe a file on your server:

```typescript
import { readFile } from 'node:fs/promises'
import { generateTranscription } from '@tanstack/ai'
import { openRouterTranscription } from '@tanstack/ai-openrouter'

const audio = await readFile('recording.wav')
const result = await generateTranscription({
  adapter: openRouterTranscription('openai/whisper-1'),
  threadId: 'recording',
  audio: audio.toString('base64'),
  language: 'en',
  responseFormat: 'verbose_json',
  modelOptions: {
    audioFormat: 'wav',
    timestamp_granularities: ['word', 'segment'],
  },
})

console.log(result.text, result.usage?.cost)
```

`createOpenRouterTranscription(model, apiKey, config?)` accepts an explicit key. Both factories accept the usual OpenRouter configuration, including `serverURL` and `httpClient`.

- Audio can be a `File`, `Blob`, `ArrayBuffer`, base64 string, data URL, or HTTP(S) URL.
- Set `modelOptions.audioFormat` for raw base64 or an `ArrayBuffer`. A file uses its MIME type when that type is a known audio format. Otherwise a `File` uses the filename extension.
- `json` is the default response format. `verbose_json` adds timestamps on models that accept it. `openai/gpt-4o-transcribe` and `openai/gpt-4o-mini-transcribe` accept only `json`. If you set `modelOptions.diarize` to `true`, set `responseFormat` to `verbose_json`.
- Pass routing preferences through `modelOptions.provider`. For an HTTP(S) URL, the upstream provider downloads the audio. If the URL path has no file extension, set `audioFormat`.
- When the provider sends timestamps or a segment speaker, the result includes them. When the provider sends billed seconds or cost, usage includes those values. When the provider does not send token counts, those counts are 0.

`OPENROUTER_TRANSCRIPTION_MODELS` lists known models for autocomplete. You can also pass any STT model id available to your account.

The result type has no fields for transcript confidence or word speaker labels. See the [OpenRouter STT reference](https://openrouter.ai/docs/guides/overview/multimodal/stt) for model limits and provider options.
