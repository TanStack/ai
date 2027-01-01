---
title: Google Gemini
id: gemini-adapter
order: 3
description: "Use Google Gemini in TanStack AI with @tanstack/ai-gemini: multimodal chat with thinking, native image generation, speech, embeddings, video understanding, and Google tools."
keywords:
  - tanstack ai
  - gemini
  - google gemini
  - nano banana
  - image generation
  - adapter
  - google ai
---

The Gemini adapter calls Gemini for multimodal chat, thinking, and Google tools. It also calls image, speech, embedding, music, and video models.

Need Gemini on Vertex AI, for regional endpoints and Google Cloud credentials? Use the [Vertex adapter](./vertex).

## 1. Install

<!-- ::start:tabs variant="package-manager" mode="install" -->

react: @tanstack/ai-gemini
vue: @tanstack/ai-gemini
solid: @tanstack/ai-gemini
svelte: @tanstack/ai-gemini
preact: @tanstack/ai-gemini
angular: @tanstack/ai-gemini
vanilla: @tanstack/ai-gemini
octane: @tanstack/ai-gemini

<!-- ::end:tabs -->

## 2. Set the API key

1. Open [Google AI Studio](https://aistudio.google.com/apikey).
2. Create an API key.
3. Put the key in the environment of your server:

```bash
GEMINI_API_KEY=your-api-key-here
```

The short factories (`geminiText`, `geminiImage`, and the others) read `GOOGLE_API_KEY` first, then `GEMINI_API_KEY`. To pass the key in code, use the `create*` factory of the same adapter:

```typescript
import { createGeminiChat } from "@tanstack/ai-gemini";

const adapter = createGeminiChat("gemini-3.8-flash", process.env.GEMINI_API_KEY!);
```

## 3. Stream a chat from the server

```typescript
import {
  chat,
  chatParamsFromRequest,
  toServerSentEventsResponse,
} from "@tanstack/ai";
import { geminiText } from "@tanstack/ai-gemini";

export async function POST(request: Request) {
  const { messages, threadId, runId } = await chatParamsFromRequest(request);

  const stream = chat({
    adapter: geminiText("gemini-3.8-flash"),
    messages,
    threadId,
    runId,
  });

  return toServerSentEventsResponse(stream);
}
```

`gemini-3.8-flash` takes text, images, audio, video, and documents. It supports thinking, built-in tools, structured output, and caching. During streaming, the adapter skips leading whitespace-only chunks before text starts or right after a tool call, and keeps subsequent whitespace-only chunks in that text segment.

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

You now have a streaming Gemini chat. [Tools](../tools/tools) and [Structured Outputs](../structured-outputs/overview) work the same as with every adapter.

## Images

`geminiImage` takes the Gemini native image models (Nano Banana), such as `gemini-nano-banana-3`. Set an aspect ratio and a resolution tier in `size`, for example `"16:9_4K"`. You can edit the last image with a short prompt.

```typescript
import { generateImage } from "@tanstack/ai";
import { geminiImage } from "@tanstack/ai-gemini";

const result = await generateImage({
  adapter: geminiImage("gemini-nano-banana-3"),
  prompt: "A futuristic cityscape at sunset",
  threadId: "thread-1",
  numberOfImages: 1,
  size: "16:9_4K",
});

console.log(result.images);
```

The sizes of each model, image edits, and the image options are on [Gemini: Advanced](./gemini-advanced#images). Transparent images, upscales, SVGs, and grounding are on [Gemini Image Features](../media/gemini-image-features). For a full app, see the [media generation example](https://github.com/TanStack/ai/tree/main/examples/ts-react-chat). Open **Media** and select **Nano Banana 3**.

## Video understanding

Ask questions about a video: "what happens at 0:30?", "summarize the demo", "list every product shown". A video is too large to send inline, so upload it to the Gemini Files API first:

- `uploadGeminiFile()` uploads the file and waits until it is ready.
- `geminiVideoPart()` turns that upload into a content part for a message.

Set `pollIntervalMs` to a value above 0 and at most 2,147,483,647 milliseconds. The default is 5,000.
Set `timeoutMs` to 0 or more milliseconds, or use `Infinity` to wait without a deadline. The default is 300,000.
`uploadGeminiFile()` rejects invalid values before it uploads the file.

```typescript
import { chat, toServerSentEventsResponse } from "@tanstack/ai";
import { geminiText, uploadGeminiFile, geminiVideoPart } from "@tanstack/ai-gemini";

export async function POST(request: Request) {
  const file = await uploadGeminiFile("./demo.mp4", { mimeType: "video/mp4" });

  const stream = chat({
    adapter: geminiText("gemini-3.8-flash"),
    messages: [
      {
        role: "user",
        content: [
          { type: "text", content: "Summarize this video and cite timestamps." },
          geminiVideoPart(file),
        ],
      },
    ],
    threadId: "thread-1",
  });

  return toServerSentEventsResponse(stream);
}
```

To change the frame rate, cut a clip, or let the model explore the video, see [Video understanding options](./gemini-advanced#video-understanding-options).

## Speech

Gemini speech is experimental.

```typescript
import { generateSpeech } from "@tanstack/ai";
import { geminiSpeech } from "@tanstack/ai-gemini";

const result = await generateSpeech({
  adapter: geminiSpeech("gemini-3.1-flash-tts-preview"),
  text: "Hello from Gemini TTS!",
  threadId: "thread-1",
});

console.log(result.audio); // Base64 encoded audio
```

For a dialogue with two voices, see [Speech with two speakers](./gemini-advanced#speech-with-two-speakers).


## Live transcription

`geminiLiveTranscription` streams speech-to-text for [`transcriptionSession()`](../media/live-transcription). Send audio as it arrives, for example from a phone call:

```typescript
import { transcriptionSession } from '@tanstack/ai'
import { geminiLiveTranscription } from '@tanstack/ai-gemini'

const session = await transcriptionSession({
  adapter: geminiLiveTranscription('gemini-3.5-transcribe-live'),
  audio: { encoding: 'mulaw', sampleRate: 8000 },
})

session.on('final', (event) => console.log(event.text))
```

It takes 16 kHz PCM, so the session converts phone audio for you. A session lasts up to 10 minutes.

## Embeddings

```typescript
import { embed } from "@tanstack/ai";
import { geminiEmbedding } from "@tanstack/ai-gemini";

const result = await embed({
  adapter: geminiEmbedding("gemini-embedding-001"),
  input: "a red guitar",
  dimensions: 1536,
  modelOptions: {
    taskType: "RETRIEVAL_DOCUMENT",
  },
});

console.log(result.embeddings[0]?.vector);
```

- The embedding endpoint of the Gemini API does not report token usage, so `result.usage` is absent.
- This adapter does not support `multimodalembedding@001`, which is a Vertex-only model.

See the [Embeddings guide](../embeddings.md).

## Summarization

```typescript
import { summarize } from "@tanstack/ai";
import { geminiSummarize } from "@tanstack/ai-gemini";

const result = await summarize({
  adapter: geminiSummarize("gemini-3.1-pro-preview"),
  text: "Your long text to summarize...",
  threadId: "thread-1",
  maxLength: 100,
  style: "concise", // "concise" | "bullet-points" | "paragraph"
});

console.log(result.summary);
```

## Music, video, voice, and files

- **Music**: `geminiAudio` makes music with the Lyria models. Experimental. See [Audio Generation](../media/audio-generation).
- **Video**: `geminiVideo` makes videos with Veo and Gemini Omni. See [Video Generation](../media/video-generation).
- **Realtime voice**: `geminiRealtime` and `geminiRealtimeToken` run a live voice chat. See [Realtime Voice Chat](../media/realtime-chat).
- **Files**: `geminiFiles` uploads media to the Gemini Files API. See [Files API](../advanced/files-api).

## Provider tools

Gemini runs some tools itself, such as Google Search and a code sandbox. Import them from `@tanstack/ai-gemini/tools` and add them to `tools`:

```typescript
import { chat } from "@tanstack/ai";
import { geminiText } from "@tanstack/ai-gemini";
import { googleSearchTool } from "@tanstack/ai-gemini/tools";

const stream = chat({
  adapter: geminiText("gemini-3.8-flash"),
  messages: [{ role: "user", content: "What's the weather in Tokyo right now?" }],
  threadId: "thread-1",
  tools: [googleSearchTool()],
});
```

Tools that search or read:

- `googleSearchTool` and `googleSearchRetrievalTool`: search Google.
- `googleMapsTool`: find places and directions.
- `urlContextTool`: read the URLs in the conversation.
- `fileSearchTool`: search files in Gemini file search stores.

Tools that act:

- `codeExecutionTool`: run Python in a sandbox.
- `computerUseTool`: control a virtual desktop.

Each tool, with a full sample, is on [Gemini: Advanced](./gemini-advanced#provider-tools). For which models take which tool, see [Provider Tools](../tools/provider-tools.md).

## Computer use

Pass `geminiText` and the tools from `createComputerUse` to `chat()`. Gemini can [switch between your desktop and a separate Chromium browser](../computer-use/drivers#let-the-model-switch-between-your-desktop-and-a-browser).

**Run this only on a machine you control.** The model can see the screen and act in signed-in apps. For browser access alone, use [`playwrightComputer`](../computer-use/computer-use#2-give-the-model-a-browser).

```ts
import { chat, maxIterations } from '@tanstack/ai'
import { localComputer } from '@tanstack/ai-computer-local'
import { playwrightAdapter } from '@tanstack/ai-computer-playwright'
import { createComputerUse } from '@tanstack/ai-computer-use'
import { geminiText } from '@tanstack/ai-gemini'

const computer = createComputerUse({
  driver: localComputer({ browser: playwrightAdapter() }),
})

export function run(task: string, threadId: string) {
  return chat({
    adapter: geminiText('gemini-4-hydrogen'),
    messages: [{ role: 'user', content: task }],
    threadId,
    tools: computer.tools,
    middleware: [computer.middleware],
    interrupts: [computer.interrupt],
    agentLoopStrategy: maxIterations(15),
  })
}
```

Try "Open tanstack.com in the separate browser and tell me the page title." Call `await computer.close(threadId)` when the conversation ends.

If Gemini asks for confirmation, the run pauses. [Show the approval card and resume the run](../computer-use/safety-checks). The adapter returns a screenshot with the result.

Use `geminiText` for this setup. The experimental Interactions adapter does not support it. Add [`computerUseTool`](./gemini-advanced#computerusetool) only if you handle the actions yourself.

## Evaluate

Sometimes you need an answer your code can branch on, not chat text: a queue name, an urgency level, or a yes or no. Use `geminiDecider` with `decide()` to ask typed questions about one shared `state`. The adapter calls the Gemini Decisions API (`/v1beta/decisions`):

```typescript
import { decide, choice, score, boolean } from "@tanstack/ai";
import { geminiDecider } from "@tanstack/ai-gemini";

const ticket = {
  subject: "Charged twice for the same invoice",
  body: "Please refund the extra payment.",
};

const result = await decide({
  adapter: geminiDecider("gemini-decision-1"),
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

console.log(result.queue.value); // "billing"
console.log(result.urgency.value); // "medium"
console.log(result.refund.value); // true
console.log(result.meta.usage);
```

`geminiDecider` reads `GOOGLE_API_KEY` or `GEMINI_API_KEY`. To pass a key yourself, use `createGeminiDecider("gemini-decision-1", "AIza...")`.

- `gemini-decision-1` is the Decisions model.
- An object `state` goes to Gemini as the request `input`.
- `boolean()` questions work. The adapter maps the `true` and `false` criteria to Gemini's `true_description` and `false_description` fields.

See the [Evaluate guide](../evaluate/evaluate) for the question helpers, the result shape, abort, and middleware.

## Models and options

### Model options

Provider options go in `modelOptions`, with the camelCase names of the Gemini SDK. This includes the sampling options `temperature`, `topP`, and `maxOutputTokens`:

```typescript
import { chat } from "@tanstack/ai";
import { geminiText } from "@tanstack/ai-gemini";

const stream = chat({
  adapter: geminiText("gemini-3.8-flash"),
  messages: [{ role: "user", content: "Hello!" }],
  threadId: "thread-1",
  modelOptions: {
    maxOutputTokens: 2048,
    temperature: 0.7,
    topP: 0.9,
    topK: 40,
    stopSequences: ["END"],
  },
});
```

- For JSON output, set `responseMimeType: "application/json"`. For typed output, use [Structured Outputs](../structured-outputs/overview).
- Sampling options do not go at the root of `chat()`. See [Moving Sampling Options into modelOptions](../migration/sampling-options-to-model-options).

### Reasoning

Want Gemini to think harder? Set `reasoning` on `chat()`:

```typescript
import { chat } from "@tanstack/ai";
import { geminiText } from "@tanstack/ai-gemini";

const stream = chat({
  adapter: geminiText("gemini-3.8-flash"),
  messages: [{ role: "user", content: "Plan a database migration." }],
  threadId: "thread-1",
  reasoning: "high",
});
```

What goes to Gemini:

- Gemini 3 and Gemini 4 models: `thinkingConfig.thinkingLevel`.
- Gemini 2.5 models: `thinkingConfig.thinkingBudget`. Set it with `budgetTokens`, or the level picks it. `off` sends a budget of `0`.
- `summary` sets `thinkingConfig.includeThoughts`, so the thinking text streams.
- `geminiTextInteractions`: `generation_config.thinking_level` and `thinking_summaries`.

For a custom model with `geminiText`, [declare its levels with `createModel`](../advanced/extend-adapter#set-reasoning-levels-for-a-custom-model).

The levels of each model:

| Model | Levels | `budgetTokens` |
| --- | --- | --- |
| `gemini-4-neon`, `gemini-4-hydrogen` | `low`, `medium`, `high`, `xhigh` | no |
| `gemini-4-carbon`, `gemini-4-argon`, `gemini-3.8-flash`, `gemini-3.7-flash`, `gemini-3.1-pro-preview`, `gemini-3.1-pro-preview-customtools` | `low`, `medium`, `high` | no |
| `gemini-3.6-flash`, `gemini-3.5-flash`, `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`, `gemini-3.1-flash-lite-preview`, `gemini-3-flash-preview` | `minimal` to `high` | no |
| `gemini-2.5-pro` | `minimal` to `high` | yes |
| `gemini-2.5-flash`, `gemini-2.5-flash-lite` | `off`, `high` | yes |

A Gemini 2.5 budget:

```typescript
import { chat } from "@tanstack/ai";
import { geminiText } from "@tanstack/ai-gemini";

const stream = chat({
  adapter: geminiText("gemini-2.5-pro"),
  messages: [{ role: "user", content: "Check this proof." }],
  threadId: "thread-1",
  reasoning: { level: "high", budgetTokens: 8000 },
});
```

Image models keep their own `thinkingConfig` in `modelOptions`. See [Image model options](./gemini-advanced#image-model-options).

### Structured output errors

If you call `adapter.structuredOutput()` directly and Gemini rejects the request, catch the original `ApiError`. Read its `status` for the HTTP code, such as `429` for a quota limit. If a custom fetch rejects with a value other than an `Error`, the adapter puts that value in `error.cause`.

### Filtered responses

When a Gemini content filter stops a reply, the stream still ends with `RUN_FINISHED`. `metadata.tanstack.finishReason` is `"content_filter"`. The text before the stop is already in the message, so decide whether to show it:

```typescript
import { chat } from "@tanstack/ai";
import { geminiText } from "@tanstack/ai-gemini";

const stream = chat({
  adapter: geminiText("gemini-3.8-flash"),
  messages: [{ role: "user", content: "Hello!" }],
  threadId: "thread-1",
});

for await (const chunk of stream) {
  if (chunk.type === "RUN_FINISHED" && chunk.metadata?.tanstack?.finishReason === "content_filter") {
    console.warn("Gemini filtered the reply.");
  }
}
```

Read `metadata.providerStopReason` on `RUN_FINISHED` or `RUN_ERROR` for the Gemini candidate's original `finishReason`. For example, `SAFETY` and `RECITATION` both map to `content_filter`. A blocked prompt has no candidate, so it has no `providerStopReason`.

The Gemini finish reasons that set `"content_filter"`:

- Text: `SAFETY`, `RECITATION`, `BLOCKLIST`, `PROHIBITED_CONTENT`, and `SPII`.
- Image: `IMAGE_SAFETY`, `IMAGE_PROHIBITED_CONTENT`, and `IMAGE_RECITATION`.

A filtered structured output ends with `RUN_ERROR` and code `content_filter` instead. A reply cut at `maxOutputTokens` ends with `RUN_ERROR` and code `max_tokens`. A reply the model could not complete ends with `RUN_ERROR` too: `MALFORMED_FUNCTION_CALL` gives code `malformed_function_call` and `LANGUAGE` gives code `language`.

### Models

Newest first. The package exports the full lists, for example `GeminiTextModels`.

| Activity | Factory | Models |
| --- | --- | --- |
| Chat | `geminiText` | `gemini-4-neon`, `gemini-4-hydrogen`, `gemini-4-carbon`, `gemini-4-argon`, `gemini-3.8-flash`, `gemini-3.7-flash`, `gemini-3.6-flash`, `gemini-3.5-flash`, `gemini-3.5-flash-lite`, `gemini-3.1-pro-preview`, `gemini-3.1-pro-preview-customtools`, `gemini-3-flash-preview`, `gemini-3.1-flash-lite`, `gemini-3.1-flash-lite-preview`, `gemini-2.5-pro`, `gemini-2.5-flash`, `gemini-2.5-flash-lite` |
| Images | `geminiImage` | `gemini-nano-banana-3`, `gemini-nano-banana-2.1`, `gemini-3.1-flash-image`, `gemini-3.1-flash-lite-image`, `gemini-3-pro-image` |
| Speech | `geminiSpeech` | `gemini-3.8-flash-tts`, `gemini-3.8-flash-lite-tts`, `gemini-3.1-flash-tts-preview`, `gemini-2.5-flash-preview-tts`, `gemini-2.5-pro-preview-tts` |
| Music | `geminiAudio` | `lyria-3-pro-preview`, `lyria-3-clip-preview` |
| Video | `geminiVideo` | `veo-3.1-generate-preview`, `veo-3.1-fast-generate-preview`, `veo-3.1-lite-generate-preview`, `gemini-omni-1.2-flash`, `gemini-omni-1.1-flash` |
| Embeddings | `geminiEmbedding` | `gemini-embedding-001` |
| Evaluate | `geminiDecider` | `gemini-decision-1` |

`adapter.inputModalities` lists the input kinds of the selected model. See [Check what a model accepts](../advanced/extend-adapter#check-what-a-model-accepts).

## Advanced

These topics are on [Gemini: Advanced](./gemini-advanced):

- Configuration and a proxy or gateway.
- Conversation history with the experimental Interactions adapter.
- Image sizes, image edits, and image options.
- Video understanding options and speech with two speakers.
- Every provider tool, with a full sample, and the API reference.
