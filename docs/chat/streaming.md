---
title: Streaming
id: streaming-responses
order: 2
description: "Show the reply in the UI while the model writes it. Stream from the server, render with useChat, and cancel a run."
keywords:
  - tanstack ai
  - streaming
  - streaming responses
  - real-time ai
  - async iterable
  - chunks
  - useChat
---

`chat()` returns each token while the model writes the reply. `useChat` renders those tokens. Call `stop()` to cancel the run.


## Quick setup

### 1. Send the stream from the server

Call `chat()`. Then wrap the result with `toServerSentEventsResponse`:

```typescript
// api/chat.ts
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

### 2. Render the stream with `useChat`

```tsx
import { useState } from "react";
import { useChat, fetchServerSentEvents } from "@tanstack/ai-react";

export function Chat() {
  const [input, setInput] = useState("");
  const { messages, sendMessage, isLoading, stop } = useChat({
    connection: fetchServerSentEvents("/api/chat"),
    threadId: "support-chat",
  });

  return (
    <>
      {messages.map((message) => (
        <div key={message.id}>
          {message.parts.map((part, index) =>
            part.type === "text" ? <p key={index}>{part.content}</p> : null,
          )}
        </div>
      ))}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (input.trim() === "") {
            return;
          }
          sendMessage(input);
          setInput("");
        }}
      >
        <input
          value={input}
          onChange={(event) => setInput(event.target.value)}
        />
        {isLoading ? (
          <button type="button" onClick={stop}>
            Stop
          </button>
        ) : (
          <button type="submit">Send</button>
        )}
      </form>
    </>
  );
}
```

Send a message. The text grows in the UI while the tokens arrive.

The same pattern works in every UI framework. See [Quick Start](../getting-started/quick-start) for your framework.

## How it works

- `chatParamsFromRequest` reads the AG-UI body that `useChat` sends.
- `chat()` returns a stream of events. `toServerSentEventsResponse` writes them to the response as Server-Sent Events.
- `useChat` reads the events and updates `messages` after each chunk. `isLoading` is `true` while the run is in progress.

If your network blocks SSE, pick another transport on [Transports](../transports/overview).

## Cancel a run

Call `stop()` on the client. The client aborts the fetch.

To stop the model on the server too, give the same `AbortController` to `chat()` and to `toServerSentEventsResponse`:

```typescript
import {
  chat,
  chatParamsFromRequest,
  toServerSentEventsResponse,
} from "@tanstack/ai";
import { openaiText } from "@tanstack/ai-openai";

export async function POST(request: Request) {
  const { messages, threadId, runId } = await chatParamsFromRequest(request);
  const abortController = new AbortController();

  const stream = chat({
    adapter: openaiText("gpt-6.1-sol"),
    messages,
    threadId,
    runId,
    abortController,
  });

  return toServerSentEventsResponse(stream, { abortController });
}
```

After `stop()`:

- An `AbortError` is expected.
- Pending client-tool work for that turn does not continue.
- A later `addToolResult()` for that turn has no effect.

### Set a timeout

Pass `timeout` in milliseconds to set a total deadline that signals cancellation for one `chat()` call. There is no default timeout.

```typescript
import { chat } from "@tanstack/ai";
import { openaiText } from "@tanstack/ai-openai";

const abortController = new AbortController();

try {
  const result = await chat({
    adapter: openaiText("gpt-6.3-astra"),
    messages: [{ role: "user", content: "Summarize this report." }],
    threadId: "thread-1",
    stream: false,
    timeout: 30_000,
    abortController,
  });
  console.log(result.text);
} catch (error) {
  if (error instanceof Error && error.name === "TimeoutError") {
    // Fall back to another model or retry.
  }
  throw error;
}
```

- `timeout` composes with `abortController`. The first abort wins and keeps its reason.
- A timeout rejects with a `TimeoutError`, even when an adapter ignores the signal.
- Middleware gets `onAbort` once with `timedOut: true`. When a deadline expires on an active run, durable sandbox and persistence middleware end the run. Already-interrupted runs keep their workspace and pending continuation.
- The timer clears when the run settles.
- If the deadline expires during a successful `onFinish` hook, `chat()` returns the result. If `onFinish` throws, `chat()` throws that error. Once `onError` begins, later cancellation does not replace the selected failure.
- Custom tools, middleware hooks, or deferred side effects that ignore `abortSignal` can delay settlement until they return. A managed MCP source that ignores cancellation can delay its own `close()` until its in-flight MCP setup or `onDiscoveryError` callback settles.

## Smooth the text

Some models send text in large or uneven pieces. To show it word by word, pass a `SmoothStrategy` to `useChat`:

```tsx
import { SmoothStrategy, fetchServerSentEvents, useChat } from "@tanstack/ai-react";

const streamProcessor = {
  chunkStrategy: new SmoothStrategy({ delayMs: 20 }),
};

export function Chat({ threadId }: { threadId: string }) {
  const { messages, sendMessage } = useChat({
    threadId,
    connection: fetchServerSentEvents("/api/chat"),
    streamProcessor,
  });

  return (
    <div>
      {messages.map((message) => (
        <p key={message.id}>
          {message.parts.map((part) =>
            part.type === "text" ? part.content : null,
          )}
        </p>
      ))}
      <button onClick={() => sendMessage("Hello")}>Send</button>
    </div>
  );
}
```

The server code does not change. This is the endpoint that the example uses:

```typescript
import {
  chat,
  chatParamsFromRequest,
  toServerSentEventsResponse,
} from "@tanstack/ai";
import { openaiText } from "@tanstack/ai-openai";

export async function POST(request: Request) {
  const { messages, threadId, runId } = await chatParamsFromRequest(request);

  return toServerSentEventsResponse(
    chat({ adapter: openaiText("gpt-6.1-sol"), messages, threadId, runId }),
  );
}
```

- `delayMs`: the time between two pieces, in milliseconds. The default is `10`.
- `chunking`: `"word"` (the default), `"line"`, or an `Intl.Segmenter`.

Japanese, Chinese and Thai do not put spaces between words. With `"word"`, such text shows only at a line break or at the end. Pass an `Intl.Segmenter` for these languages:

```typescript
import { SmoothStrategy } from "@tanstack/ai-client";

export const japanese = new SmoothStrategy({
  chunking: new Intl.Segmenter("ja", { granularity: "word" }),
});
```

If two words have no space between them, more text can change where one word ends. `SmoothStrategy` holds the last two adjacent words until more text arrives or the message ends. A longer word can still appear in parts.

Only the text on screen waits:

- **`messages` holds the text on screen.** It can be shorter than the reply for a moment after `status` is `"ready"`. To save a reply, use the message that `onFinish` gets.
- **Everything else has the full text.** This is true for persistence, the next request, and `getMessages()` of a `ChatClient`.
- **Tool calls run at once.** They can show before the text in front of them is complete.
- **After `stop()`, the text that has arrived shows at once.**

Reasoning, structured output, and the text of subagents show as they arrive.

To write your own pace, add `createScheduler` to a `ChunkStrategy`. This one shows one letter per frame:

```typescript
import type { ChunkStrategy } from "@tanstack/ai-client";

export const typewriter: ChunkStrategy = {
  shouldEmit: () => true,
  createScheduler(emitDelta) {
    let waiting = "";
    let frame = 0;

    const showNext = () => {
      frame = 0;
      const [letter] = waiting;
      if (!letter) return;
      waiting = waiting.slice(letter.length);
      frame = requestAnimationFrame(showNext);
      emitDelta(letter);
    };

    return {
      push(delta) {
        waiting += delta;
        if (!frame) showNext();
      },
      finish() {},
      cancel() {
        cancelAnimationFrame(frame);
        waiting = "";
      },
    };
  },
};
```

The client creates one scheduler for each block of text in a message. It calls `finish()` when the block is complete, and `cancel()` when the text must not change any more. If a `TEXT_MESSAGE_CHUNK` starts a new message, the client calls `finish()` for the previous shorthand message.

## Where to go next

- **The user sends while a reply streams.** By default, the message waits in `queue`. See [Message Queue](./queueing).
- **You need the event types, the thread ids, or the tool parts.** See [Stream Events](./stream-events).
- **The model thinks before it answers.** See [Thinking and Reasoning](./thinking-content).
- **A page refresh must not lose the stream.** See [Resumable Streams](../resumable-streams/overview).

## Advanced

### Stream without HTTP

You can iterate `chat()` yourself. Branch on `chunk.type`, then read `chunk.delta`:

```typescript
import { chat } from "@tanstack/ai";
import { openaiText } from "@tanstack/ai-openai";

const stream = chat({
  adapter: openaiText("gpt-6.1-sol"),
  messages: [{ role: "user", content: "Hello!" }],
  threadId: "thread-1",
});

for await (const chunk of stream) {
  if (chunk.type === "TEXT_MESSAGE_CONTENT") {
    process.stdout.write(chunk.delta);
  }
}
```

### Client callbacks

`useChat` takes two callbacks for the stream:

- `onChunk`: runs for each event.
- `onFinish`: runs with the completed message.

### A bad request body

If the body is not valid, `chatParamsFromRequest` throws a `Response` with status 400. If your framework does not send a thrown `Response` as the HTTP reply, catch it and return it.

### Backpressure

The response stream pauses `chat()` when its output queue is full. It reads more chunks when the client reads the queued data. `toHttpResponse` with NDJSON does the same.

A response with `durability` does not pause. Its run keeps writing to the log.

### Main-thread work on the client

The shared `ChatClient` processes the chunks that are ready in order. It does not add a task between each chunk. After a fixed amount of work, it yields to keep the main thread responsive.

### A stream that ends too early

- **The connection drops in the middle of a line.** The client throws `StreamTruncatedError` and moves to `error`. See [Transports: Errors](../transports/overview#errors).
- **An OpenAI or OpenRouter Responses stream ends without `response.completed`.** The adapter emits `RUN_ERROR` with code `incomplete-stream`. This applies to chat and to structured output. The text that arrived stays available. The run does not call `onFinish`.
- **A Chat Completions stream ends without a finish.** See below.
- **The reply has no stream event at all.** For example, the base URL is wrong and the server answers 200 with a web page or a JSON error. Adapters built on `@tanstack/openai-base` emit `RUN_ERROR` with code `incomplete-stream`. The OpenRouter adapters do the same for an empty stream.
- **An Anthropic stream ends before a stop reason.** No `message_delta` with `stop_reason` and no `message_stop` arrived. The adapter emits `RUN_ERROR` with code `incomplete-stream`. The text that arrived stays available. The run does not call `onFinish`.
- **A Bedrock Converse stream ends without `messageStop`.** The adapter closes any open text or reasoning blocks, skips unclosed tool calls, and emits `RUN_ERROR` with code `incomplete-stream`. This applies to chat and to structured output. The text that arrived stays available. The run does not call `onFinish`. An aborted request is not reported.
- **A Gemini chat stream ends without a `finishReason`.** The adapter closes the open tool calls, reasoning, and text, then emits `RUN_ERROR` with code `truncated-stream`. Gemini structured output already uses this code. The text that arrived stays available. The run does not call `onFinish`.
- **A Mistral chat stream ends without a `finish_reason`.** For example, `[DONE]` arrives right after the content. The adapter closes the open tool calls, reasoning, and text, then emits `RUN_ERROR` with code `incomplete-stream`. The text that arrived and the usage reported so far stay available. The run does not call `onFinish`.
- **An Ollama chat stream ends without a chunk with `done: true`.** The response body ends after some content, and `ollama` throws `Did not receive done or success response in stream.` The adapter closes the open reasoning and text, then emits `RUN_ERROR` with code `incomplete-stream`. The text that arrived stays available. The run does not call `onFinish`. An aborted request is not reported.

Chat Completions adapters built on `@tanstack/openai-base` also make sure that the stream finished. A started stream needs one of these:

- a non-null `finish_reason`
- a final chunk with only usage (`choices: []` with `usage`)

If neither arrives, the adapter closes the open lifecycles and emits `RUN_ERROR` with code `incomplete-stream`. The partial text stays available. The run calls `onError`, skips pending server tools, and does not call `onFinish`.

The usage-only rule keeps providers compatible. Usage on an earlier chunk, or usage next to a choice, does not count. The OpenAI SDK hides `[DONE]`, so this check cannot see that marker. A stream with only `[DONE]` after the content still needs a finish reason or a usage-only last chunk.
