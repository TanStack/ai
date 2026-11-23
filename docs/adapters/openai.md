---
title: OpenAI
id: openai-adapter
order: 1
description: "Use OpenAI models in TanStack AI with @tanstack/ai-openai: GPT chat, gpt-image images, speech, Whisper transcription, embeddings, and Sora video."
keywords:
  - tanstack ai
  - openai
  - gpt-4o
  - gpt-5
  - gpt-image
  - whisper
  - openai tts
  - adapter
  - chatgpt
---

The OpenAI adapter calls GPT for chat, and it calls image, speech, transcription, embedding, and video models from the same package.

Does your provider speak the OpenAI API, for example DeepSeek, Kimi, or a local vLLM server? Use the [OpenAI-Compatible adapter](./openai-compatible).

## Models retiring on December 11, 2026

Update calls that use the original GPT-5 or o3 models before December 11, 2026. OpenAI recommends these replacements:

- `gpt-5` and `o3`: `gpt-5.6-sol`.
- `gpt-5-mini`: `gpt-5.6-terra`.
- `gpt-5-nano`: `gpt-5.6-luna`.
- `gpt-5-pro` and `o3-pro`: `gpt-5.6-sol` with OpenAI's pro reasoning mode.

The same deadline applies to their dated snapshots and fine-tuned versions. See [OpenAI's deprecation notice](https://developers.openai.com/api/docs/deprecations#2026-06-11-gpt-5-and-o3-model-deprecations) for the full list.

The adapter keeps the old model IDs for compatibility before shutdown. The example pickers use supported replacements.

## 1. Install

<!-- ::start:tabs variant="package-manager" mode="install" -->

react: @tanstack/ai-openai
vue: @tanstack/ai-openai
solid: @tanstack/ai-openai
svelte: @tanstack/ai-openai
preact: @tanstack/ai-openai
angular: @tanstack/ai-openai
vanilla: @tanstack/ai-openai
octane: @tanstack/ai-openai

<!-- ::end:tabs -->

## 2. Set the API key

Put the key in the environment of your server:

```bash
OPENAI_API_KEY=sk-...
```

`openaiText` and the other short factories read `OPENAI_API_KEY`. To pass the key in code, use the `create*` factory of the same adapter:

```typescript
import { createOpenaiChat } from "@tanstack/ai-openai";

const adapter = createOpenaiChat("gpt-6.1-sol", process.env.OPENAI_API_KEY!);
```

## 3. Stream a chat from the server

```typescript
import {
  chat,
  chatParamsFromRequest,
  toServerSentEventsResponse,
} from "@tanstack/ai";
import { openaiText } from "@tanstack/ai-openai";

export async function POST(request: Request) {
  const { messages, threadId, runId } = await chatParamsFromRequest(request);

  const stream = chat({
    adapter: openaiText("gpt-6.1-sol"),
    messages,
    threadId,
    runId,
  });

  return toServerSentEventsResponse(stream);
}
```

If the model refuses to answer, the run ends with a `RUN_ERROR` that has `code: 'refusal'`. Its `message` is the refusal text from the model, also when the refusal is streamed.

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

You now have a streaming GPT chat. [Tools](../tools/tools) and [Structured Outputs](../structured-outputs/overview) work the same as with every adapter.

If an OpenAI Responses stream reaches its output token limit, the final
`RUN_FINISHED` event reports `finishReason: 'length'`. If OpenAI stops the
stream for content filtering, it reports `finishReason: 'content_filter'`.
Both cases preserve partial text and include token usage when OpenAI supplies it.

If the built-in client receives a final Responses event before the HTTP body closes,
the adapter delivers the event and gives the body a short time to finish in the
background. This gives API gateways time to record a completed request.

## Images

```typescript
import { generateImage } from "@tanstack/ai";
import { openaiImage } from "@tanstack/ai-openai";

const result = await generateImage({
  adapter: openaiImage("gpt-image-2.5-flare"),
  prompt: "A futuristic cityscape at sunset",
  threadId: "thread-1",
  numberOfImages: 1,
  size: "1024x1024",
  modelOptions: {
    quality: "high",
  },
});

console.log(result.images);
```

`quality` takes `low`, `medium`, `high`, or `auto`. The `gpt-image-2.6` and `gpt-image-2.5` models also take `xhigh` and `max`. See [Image Generation](../media/image-generation).

## Speech

```typescript
import { generateSpeech } from "@tanstack/ai";
import { openaiSpeech } from "@tanstack/ai-openai";

const result = await generateSpeech({
  adapter: openaiSpeech("tts-1"),
  text: "Hello, welcome to TanStack AI!",
  threadId: "thread-1",
  voice: "alloy",
  format: "mp3",
});

// result.audio holds base64-encoded audio
console.log(result.format); // "mp3"
```

- Voices: `alloy`, `ash`, `ballad`, `coral`, `echo`, `fable`, `nova`, `onyx`, `sage`, `shimmer`, `verse`.
- `modelOptions.instructions` sets how the voice speaks. It does not work with `tts-1` or `tts-1-hd`.

See [Text-to-Speech](../media/text-to-speech).

`tts-1`, `tts-1-hd`, and `gpt-4o-mini-tts` shut down on January 6, 2027. OpenAI's replacement, `gpt-realtime-2.1-mini`, cannot run on `/v1/audio/speech`. To use it, switch to the Realtime API through `openaiRealtime()` and `openaiRealtimeToken()`. See [Realtime Voice Chat](../media/realtime-chat).

## Transcription

```typescript
import { generateTranscription } from "@tanstack/ai";
import { openaiTranscription } from "@tanstack/ai-openai";
import { audioFile } from "./audio";

const result = await generateTranscription({
  adapter: openaiTranscription("whisper-1"),
  audio: audioFile, // File object or base64 string
  language: "en",
  threadId: "thread-1",
});

console.log(result.text);
```

For speaker labels, use `gpt-4o-transcribe-diarize`. See [Speaker diarization](./openai-advanced#speaker-diarization).


## Live transcription

`openaiLiveTranscription` streams speech-to-text for [`transcriptionSession()`](../media/live-transcription). Send audio as it arrives, for example from a phone call:

```typescript
import { transcriptionSession } from '@tanstack/ai'
import { openaiLiveTranscription } from '@tanstack/ai-openai'

export async function transcribe(audio: AsyncIterable<Uint8Array>) {
  const session = await transcriptionSession({
    adapter: openaiLiveTranscription('gpt-transcribe'),
    audio: { encoding: 'mulaw', sampleRate: 8000 },
  })

  const feeding = (async () => {
    try {
      for await (const chunk of audio) session.send(chunk)
    } finally {
      await session.close()
    }
  })()

  for await (const event of session) {
    if (event.type === 'final') console.log(event.text)
  }
  await feeding
}
```

It takes 24 kHz PCM, μ-law, and A-law. `gpt-transcribe` sends a `turn-end` when the speaker pauses. `gpt-live-transcribe` streams text with lower delay and has no `turn-end` while audio flows. It sends one `final` and one `turn-end` when the session closes.

## Embeddings

```typescript
import { embed } from "@tanstack/ai";
import { openaiEmbedding } from "@tanstack/ai-openai";

const result = await embed({
  adapter: openaiEmbedding("text-embedding-3-small"),
  input: ["a red guitar", "a blue drum kit"],
});

console.log(result.embeddings[0]?.vector);
console.log(result.usage?.promptTokens);
```

Both models (`text-embedding-3-small` and `text-embedding-3-large`) take the top-level `dimensions` option to make the vectors shorter:

```typescript
import { embed } from "@tanstack/ai";
import { openaiEmbedding } from "@tanstack/ai-openai";

const result = await embed({
  adapter: openaiEmbedding("text-embedding-3-large"),
  input: "a red guitar",
  dimensions: 1024,
});
```

See the [Embeddings guide](../embeddings.md).

## Summarization

```typescript
import { summarize } from "@tanstack/ai";
import { openaiSummarize } from "@tanstack/ai-openai";

const result = await summarize({
  adapter: openaiSummarize("gpt-5-mini"),
  text: "Your long text to summarize...",
  threadId: "thread-1",
  maxLength: 100,
  style: "concise", // "concise" | "bullet-points" | "paragraph"
});

console.log(result.summary);
```

## Video

`openaiVideo` makes Sora videos with `sora-2` and `sora-2-pro`. See [Video Generation](../media/video-generation).

## Realtime voice

`openaiRealtime` and `openaiRealtimeToken` run a live voice chat. See [Realtime Voice Chat](../media/realtime-chat).

`openaiLive` and `openaiLiveSession` run full-duplex voice with `gpt-live-1` and `gpt-live-1.1`. See [GPT-Live Voice](../media/live-voice).

## Files

`openaiFiles` uploads media to the OpenAI Files API, so a message can point to the file. See [Files API](../advanced/files-api).

## Evaluate

Sometimes you need an answer that your code can branch on, not chat text: a queue name, an urgency level, or a yes or no. Use `openaiDecider` with `decide()` to ask typed questions about one shared `state`. The adapter calls the OpenAI Decisions API (`/v1/decisions`):

```typescript
import { decide, choice, score, boolean } from "@tanstack/ai";
import { openaiDecider } from "@tanstack/ai-openai";

const ticket = {
  subject: "Charged twice for the same invoice",
  body: "Please refund the extra payment.",
};

const result = await decide({
  adapter: openaiDecider("gpt-6-luna"),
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

`openaiDecider` reads `OPENAI_API_KEY`. To pass a key yourself, use `createOpenaiDecider("gpt-6-luna", "sk-...")`.

- `gpt-6-luna` is the only Decisions model.
- An object `state` goes to OpenAI as JSON text.
- If OpenAI refuses to answer a question, `decide()` throws an `EvaluateError` with `code: EVALUATE_REFUSAL_CODE`. The message names the question. The error also has the usage and the raw answers that came back, for example `{ type: 'noul', noul: 0.9 }` for a `boolean()` question. Narrow it with `isEvaluateError(error)`. See [Refused questions](../evaluate/evaluate#refused-questions).
- `boolean()` questions work. The adapter adds the meaning of true and false to the instructions.

See the [Evaluate guide](../evaluate/evaluate) for the question helpers, the result shape, abort, and middleware.

### Ask a question about a screenshot

Pass inline images in `modelOptions.images`. OpenAI receives the state first, followed by the images in order. Check the screenshot for private data before you send it.

```ts
import { readFile } from 'node:fs/promises'
import { boolean, decide } from '@tanstack/ai'
import { openaiDecider } from '@tanstack/ai-openai'

const png = await readFile('screen.png')
const result = await decide({
  adapter: openaiDecider('gpt-6-luna'),
  state: 'The current checkout screen.',
  modelOptions: {
    images: [{ image_url: 'data:image/png;base64,' + png.toString('base64') }],
  },
  questions: {
    ready: boolean({ instructions: 'Is the order summary visible?' }),
  },
})
console.log(result.ready.value)
```

Use base64 data URLs for PNG, JPEG, WebP or GIF images. You can set `detail` on each image.

### Plan actions on named controls

Pass `openaiText` as the adapter for a [control plan](../computer-use/action-resolver#choose-a-planner). To plug your own desktop into a chat with `openaiText`, build [TanDive](../tutorials/tandive).

For a custom policy, `openaiControlPlan` from `@tanstack/ai-computer-use/openai` sets up a primary model and one fallback. Pass it your `task`, `include`, `allow` and `verify` checks. Add `verifyStep` for a button press. The fallback needs your explicit `allowResume` check after any completed action.

### Reuse a connection for computer tasks

On Node.js, install the optional `ws` package. Use one `openaiResponsesSocket` connection per user. Keep the connection on the server.

<!-- ::start:tabs variant="package-manager" mode="install" -->

react: ws
vue: ws
solid: ws
svelte: ws
preact: ws
angular: ws
octane: ws
vanilla: ws

<!-- ::end:tabs -->

```ts
import { chat } from '@tanstack/ai'
import { createComputerUse } from '@tanstack/ai-computer-use'
import { playwrightComputer } from '@tanstack/ai-computer-playwright'
import { openaiText } from '@tanstack/ai-openai'
import { openaiResponsesSocket } from '@tanstack/ai-openai/responses-socket'

const controller = new AbortController()
const socket = await openaiResponsesSocket({ signal: controller.signal })
const adapter = openaiText('gpt-6.3-astra', {
  fetch: socket.fetch,
  maxRetries: 0,
})
const computer = createComputerUse({
  driver: playwrightComputer({ startUrl: 'https://tanstack.com' }),
})
try {
  for (const task of ['Read the page title.', 'List the visible links.']) {
    if (!socket.nextTask()) throw new Error('Connection closed')
    const threadId = crypto.randomUUID()
    const stream = chat({
      adapter,
      threadId,
      messages: [{ role: 'user', content: task }],
      tools: computer.tools,
      middleware: [computer.middleware],
      interrupts: [computer.interrupt],
      abortController: controller,
    })
    for await (const event of stream) {
      if (event.type === 'RUN_ERROR') throw new Error(event.message)
      if (event.type === 'TEXT_MESSAGE_CONTENT') console.log(event.delta)
    }
    await computer.close(threadId)
  }
} finally {
  socket.close()
  await computer.close()
}
```

- The socket accepts computer and function results, including `navigate` and `accessibility`. Each result must match its call ID and type.
- Finish one stream before you start the next. `nextTask()` clears the previous response ID and timings. The connection stays open.
- Within a task, the transport sends the new tool results with `previous_response_id`. It sets `store: false`.
- Read `socket.requests` after each task for request sizes and timings. Read `socket.connectMs` before the first reset.
- To cancel, abort the controller. Cancellation closes the connection. Check the screen before you retry an interrupted action.

The transport supports streaming requests to the OpenAI Responses endpoint. Use it for a [computer session](../computer-use/computer-use) that continues with tool results.

## Provider tools

OpenAI runs some tools itself, such as web search and a code sandbox. Import them from `@tanstack/ai-openai/tools` and add them to `tools`:

```typescript
import { chat } from "@tanstack/ai";
import { openaiText } from "@tanstack/ai-openai";
import { webSearchTool } from "@tanstack/ai-openai/tools";

const stream = chat({
  adapter: openaiText("gpt-6.1-sol"),
  messages: [{ role: "user", content: "What's new in AI this week?" }],
  threadId: "thread-1",
  tools: [webSearchTool({ type: "web_search" })],
});
```

Tools that OpenAI runs:

- `webSearchTool` and `webSearchPreviewTool`: search the web, with citations.
- `fileSearchTool`: search your OpenAI vector stores.
- `imageGenerationTool`: make images inside the chat.
- `codeInterpreterTool`: run Python in a sandbox.
- `mcpTool`: connect a remote MCP server.

Tools that your app runs when the model asks:

- `localShellTool` and `shellTool`: run shell commands.
- `applyPatchTool`: apply a file diff.
- `computerUseTool`: control a virtual desktop.
- `customTool`: a Responses API tool with your own name and format.

Each tool, with a full sample, is on [OpenAI: Advanced](./openai-advanced#provider-tools). For which models take which tool, see [Provider Tools](../tools/provider-tools.md).

## Models and options

### Model options

Provider options go in `modelOptions`. This includes the sampling options `temperature`, `top_p`, and `max_output_tokens`:

```typescript
import { chat } from "@tanstack/ai";
import { openaiText } from "@tanstack/ai-openai";

const stream = chat({
  adapter: openaiText("gpt-4.1"),
  messages: [{ role: "user", content: "Hello!" }],
  threadId: "thread-1",
  modelOptions: {
    temperature: 0.7,
    max_output_tokens: 1000,
    top_p: 0.9,
  },
});
```

- On a reasoning model, `temperature`, `top_p`, and `top_logprobs` type-check only with `reasoning: "off"`. OpenAI rejects them at other efforts.
- This rule applies to these model ids:
  - The `o` models (`o3`, `o3-pro`, and more).
  - Every `gpt-5` and `gpt-6` model, except ids that end in `-chat-latest`.
- Some models have no `"off"` level (for example `gpt-6.1-sol`, `o3-deep-research`, and `o4-mini-deep-research`). On these models, the three options are always a type error.
- `service_tier` takes the tiers of the OpenAI SDK: `"auto"`, `"default"`, `"flex"`, `"scale"`, `"priority"`, `"fast"`, and `"ultrafast"`. Not every model has every tier.
- With `openaiChatCompletions`, the token limit is `max_tokens`.
- Sampling options do not go at the root of `chat()`. See [Moving Sampling Options into modelOptions](../migration/sampling-options-to-model-options).

### Reasoning

Want GPT to think harder, or not at all? Set `reasoning` on `chat()`:

```typescript
import { chat } from "@tanstack/ai";
import { openaiText } from "@tanstack/ai-openai";

const stream = chat({
  adapter: openaiText("gpt-6.1-sol"),
  messages: [{ role: "user", content: "Plan a database migration." }],
  threadId: "thread-1",
  reasoning: "xhigh",
});
```

What goes to OpenAI:

- `openaiText` and `azureOpenaiText`: `reasoning: { effort, summary: "auto" }`. The summary text streams as thinking parts. `summary: false` drops the summary.
- `openaiChatCompletions`: `reasoning_effort`. No thinking text streams back.
- `off` sends `effort: "none"` on the models that can stop thinking.

For a custom model with `openaiText` or `openaiChatCompletions`, [declare its levels with `createModel`](../advanced/extend-adapter#set-reasoning-levels-for-a-custom-model).

The levels of each model:

| Model | Levels |
| --- | --- |
| `gpt-6.1-sol`, `gpt-6.1-sol-pro`, `gpt-6-astra`, `gpt-6-astra-pro` | `low` to `max` |
| `gpt-6-sol`, `gpt-6-luna`, the `gpt-5.6` models, and their `-pro` versions | `off`, `low` to `max` |
| `gpt-5.5`, `gpt-5.4-mini`, `gpt-5.4-nano`, `gpt-5.4-image-2`, `gpt-5.2` | `off`, `low` to `xhigh` |
| `gpt-5.5-pro`, `gpt-5.2-pro` | `medium`, `high`, `xhigh` |
| `gpt-5.1` | `off`, `low`, `medium`, `high` |
| `gpt-5`, `gpt-5-mini`, `gpt-5-nano` | `minimal` to `high` |
| `gpt-chat-latest`, the `o` models, and the `codex` models | `low`, `medium`, `high` |
| `gpt-5.2-chat-latest` | `medium` |
| `gpt-5-pro` | `high` |

The other models, such as `gpt-4.1` and `gpt-4o`, take no `reasoning`. See [Reasoning](../chat/reasoning).

### Models

Newest first. The package exports the full lists, for example `OPENAI_CHAT_MODELS`.

| Activity | Factory | Models |
| --- | --- | --- |
| Chat | `openaiText` | `gpt-6.1-sol`, `gpt-6-astra`, `gpt-6-sol`, `gpt-6-luna`, the `gpt-5.6` models, `gpt-5.5`, `gpt-4.1`, `gpt-4o`, the `o` models, and more |
| Images | `openaiImage` | `gpt-image-2.6-flare`, `gpt-image-2.6-sunburst`, `gpt-image-2.5-flare`, `gpt-image-2.5-sunburst`, `gpt-image-2` |
| Speech | `openaiSpeech` | `tts-1`, `tts-1-hd`, `gpt-4o-mini-tts` |
| Transcription | `openaiTranscription` | `whisper-1`, `gpt-4o-transcribe`, `gpt-4o-mini-transcribe`, `gpt-4o-transcribe-diarize` |
| Embeddings | `openaiEmbedding` | `text-embedding-3-small`, `text-embedding-3-large` |
| Video | `openaiVideo` | `sora-2`, `sora-2-pro` |
| Evaluate | `openaiDecider` | `gpt-6-luna` |

`adapter.inputModalities` lists the input kinds of the selected model. See [Check what a model accepts](../advanced/extend-adapter#check-what-a-model-accepts).

## Advanced

These topics are on [OpenAI: Advanced](./openai-advanced):

- The Chat Completions API (`openaiChatCompletions`) and Azure OpenAI.
- Sign in with ChatGPT, so users pay with their ChatGPT plan.
- Prompt caching, native compaction, and tools added during a conversation.
- Every provider tool, with a full sample.
- The configuration options and the API reference.
