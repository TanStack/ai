---
title: Stream Events
id: stream-events
order: 3
description: "Read the AG-UI stream chunks: the event types, thread ids and run ids, tool input and output, token usage, and rate limits."
keywords:
  - tanstack ai
  - ag-ui
  - stream events
  - StreamChunk
  - threadId
  - runId
  - TOOL_CALL
  - TEXT_MESSAGE_CONTENT
---

A `chat()` stream yields text deltas, tool-call chunks, and a finish chunk. This page names each chunk.

Every chunk has a `type`. Branch on it.

## Quick setup

### 1. Read the events on the server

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
    console.log(chunk.delta);
  }
  if (chunk.type === "RUN_FINISHED") {
    console.log(chunk.usage);
    console.log(chunk.metadata?.tanstack?.finishReason);
  }
}
```

### 2. Read the events on the client

`useChat` builds `messages` from the events for you. To see each raw event, use `onChunk`:

```tsx
import { useChat, fetchServerSentEvents } from "@tanstack/ai-react";

export function Chat() {
  const { messages } = useChat({
    connection: fetchServerSentEvents("/api/chat"),
    threadId: "support-chat",
    onChunk: (chunk) => {
      if (chunk.type === "RUN_FINISHED") {
        console.log("Run done:", chunk.runId);
      }
    },
  });

  return <p>{messages.length} messages</p>;
}
```

Run it. The server prints the tokens, then the usage and the finish reason.

## Event types

`StreamChunk` follows [AG-UI](https://docs.ag-ui.com/introduction). TanStack extras live under `metadata.tanstack`.

Start with these:

| Event | Main fields |
| --- | --- |
| `RUN_STARTED` | `threadId`, `runId` |
| `TEXT_MESSAGE_START` / `CONTENT` / `END` | `messageId`, `delta` |
| `TOOL_CALL_START` / `ARGS` / `END` | `toolCallId`, `toolCallName`, args `delta` |
| `RUN_FINISHED` / `RUN_ERROR` | usage and finish reason |

Give each message its own `messageId` and set its `role` on `TEXT_MESSAGE_START`. User and system messages stay separate from the assistant message during streamed reasoning.

A rate-limited `RUN_ERROR` also says how long to wait. See [Rate limits](#rate-limits). For the provider response id, see [Read the provider response identity](#read-the-provider-response-identity).

Later, as you need them:

- `REASONING_*` and `REASONING_ENCRYPTED_VALUE`: thinking content. See [Thinking and Reasoning](./thinking-content).
- `TEXT_MESSAGE_CHUNK`, `TOOL_CALL_CHUNK`, and `REASONING_MESSAGE_CHUNK`: other forms of START / CONTENT / END. See [Chunk events](#chunk-events).
- `STEP_STARTED` and `STEP_FINISHED`: one model call. See [Model call steps](#model-call-steps).
- `CUSTOM`: `name` and `value`. See [Custom Events](../protocol/custom-events).
- `SUBAGENT_STARTED`, `SUBAGENT_FINISHED`, and `SUBAGENT_ERROR`: a child agent. See [Subagent events](#subagent-events).

## Threads and runs

Two ids frame every stream. They come from the AG-UI protocol, not from a storage layer.

- A **thread** (`threadId`) is the conversation. It stays the same across every exchange, reload, and device.
- A **run** (`runId`) is one execution inside that thread. It spans `RUN_STARTED` to `RUN_FINISHED` (or `RUN_ERROR`). Every start makes a new run id. A thread collects many runs over its life.

Tool calls and follow-up responses stream inside the same run. The full [agentic cycle](./agentic-cycle) is one run, no matter how many loops it takes.

```mermaid
flowchart LR
    subgraph thread ["Thread (threadId, stable)"]
        direction LR
        subgraph r1 ["Run r1, finished"]
            direction TB
            e1["RUN_STARTED then text then tool call then tool result then final text then RUN_FINISHED"]
        end
        subgraph r2 ["Run r2, finished"]
            direction TB
            e2["RUN_STARTED then text then RUN_FINISHED"]
        end
        subgraph r3 ["Run r3, running"]
            direction TB
            e3["RUN_STARTED then text"]
        end
        r1 --> r2 --> r3
    end
```

A run id is short-lived, so anything long-lived uses the thread:

- [Resumable streams](../resumable-streams/overview) log delivery per `runId`.
- [Server persistence](../persistence/chat-persistence#threads-runs-and-turns) stores the transcript per `threadId`.

The media generation hooks take a `threadId` too. There it names a slot, not a conversation. See [Id map](../persistence/id-map).

## Tool input and output

Read tool input and output from the `tool-call` parts of `UIMessage`, not from the raw events:

- On the server, feed the chunks into `StreamProcessor`.
- On the client, read `messages` from `useChat`.

### Server

```typescript
import { chat, StreamProcessor, toolDefinition } from "@tanstack/ai";
import { openaiText } from "@tanstack/ai-openai";
import { z } from "zod";

const weatherTool = toolDefinition({
  name: "get_weather",
  description: "Get weather for a location",
  inputSchema: z.object({
    location: z.string(),
    unit: z.enum(["celsius", "fahrenheit"]).optional(),
  }),
});

const stream = chat({
  adapter: openaiText("gpt-6.1-sol"),
  messages: [{ role: "user", content: "What is the weather in Paris?" }],
  threadId: "thread-1",
  tools: [weatherTool],
});

const processor = new StreamProcessor();
for await (const chunk of stream) {
  processor.processChunk(chunk);
}
processor.finalizeStream();

for (const message of processor.getMessages()) {
  for (const part of message.parts) {
    if (part.type === "tool-call") {
      console.log(part.name, part.input, part.output);
    }
  }
}
```

### Type-safe tool call events

Pass your `.client()` tools to `useChat`. A check on `part.name` narrows `part.input` and `part.output`:

```typescript
import { useChat, fetchServerSentEvents } from "@tanstack/ai-react";
import { toolDefinition } from "@tanstack/ai";
import { z } from "zod";

const weatherTool = toolDefinition({
  name: "get_weather",
  description: "Get weather for a location",
  inputSchema: z.object({
    location: z.string(),
    unit: z.enum(["celsius", "fahrenheit"]).optional(),
  }),
}).client(async (input) => {
  return { location: input.location };
});

const { messages } = useChat({
  connection: fetchServerSentEvents("/api/chat"),
  threadId: "support-chat",
  tools: [weatherTool],
});

for (const message of messages) {
  for (const part of message.parts) {
    if (part.type === "tool-call" && part.name === "get_weather") {
      console.log(part.input?.location);
    }
  }
}
```

You now know which chunk is text, which is a tool call, and which id is the conversation and which is one run.

## Advanced

### In process and on the wire

Some fields have a different shape in process and on the SSE or HTTP wire:

| Field | In-process `chat()` | SSE and HTTP wire |
| --- | --- | --- |
| `RUN_FINISHED` usage | TanStack `TokenUsage` (`promptTokens`) | the spec `usage` array (`inputTokens`) |
| `TOOL_CALL_END` input | `input`, parsed from the argument string | no `input`. `metadata.tanstack.args` has the argument string as the provider sent it. |

`TOOL_CALL_END` finalizes the arguments. TanStack AI ignores later `TOOL_CALL_ARGS` events for the same tool call.

Read `finishReason` from `metadata.tanstack.finishReason` in both cases. If you write a custom server, see [Event metadata](../protocol/metadata).

### Chunk events

Other AG-UI servers can send `TEXT_MESSAGE_CHUNK`, `TOOL_CALL_CHUNK`, or `REASONING_MESSAGE_CHUNK` in place of START / CONTENT / END.

- A chunk with no id continues the open stream of the same kind.
- A chunk of a different kind closes that stream.

The client builds the same message from both forms.

### Ids of unnamed messages

Some model calls send only thinking or tool calls. No text event and no `parentMessageId` names their assistant message. That message gets the id of its first reasoning message or tool call:

- If another message already has that id, the new message gets `-2`, `-3`, and so on, after the id.
- The live message and the stored message have the same id.
- A later text event or `parentMessageId` in the same model call replaces the id.
- The id of a redacted thinking block loses its `redacted_thinking-` prefix. See [Redacted thinking](./thinking-content#redacted-thinking).

### Model call steps

`chat()` puts each model call in an AG-UI step. A run with tools calls the model more than once, so it has more than one step. A run with `outputSchema` has a step for the structured-output call too.

A run with one server tool sends the events in this order:

```text
RUN_STARTED
STEP_STARTED          stepName "model-call-1"
TOOL_CALL_START / ARGS / END
STEP_FINISHED         finishReason "tool_calls"
RUN_FINISHED          finishReason "tool_calls"
TOOL_CALL_RESULT
STEP_STARTED          stepName "model-call-2"
TEXT_MESSAGE_START / CONTENT / END
STEP_FINISHED         finishReason "stop"
RUN_FINISHED          finishReason "stop"
```

The rules for the start of a run:

- Every run starts with one `RUN_STARTED`, before any other event. This is also true with `outputSchema`.
- A resumed request sends `RUN_STARTED` before the results of the calls that it answers.
- If the adapter does not send `RUN_STARTED` first, `chat()` sends its own.
- If the adapter sends `RUN_STARTED` first, the stream sends that one. It keeps the fields of the adapter, such as the model name in `metadata.tanstack.model`.

The rules for steps:

- `STEP_STARTED` comes before the first output event of a model call. A model call that fails before any output has no step.
- A model call that fails after it sends output ends with `RUN_ERROR`. It has no `STEP_FINISHED`, so do not wait for one after an error.
- `STEP_FINISHED` comes when the model call ends. Its `metadata.tanstack` has the `finishReason`, `model`, and `responseId` of that call.
- The `RUN_FINISHED` of a subagent run does not end the step of the parent.
- `chat()` owns the step boundaries. It drops `STEP_STARTED` and `STEP_FINISHED` events that an adapter sends.
- Middleware sees the step events in `onChunk`. Each model call adds two chunks, so `chunkIndex` counts them too.

`StreamProcessor` and `useChat` end the assistant message on the `STEP_FINISHED` of a model call. The text or thinking of the next model call goes into a new message. One exception: a message that holds only thinking stays open, so the thinking and text of the next call join it. A step with another name, for example one step for each node of an AG-UI graph server, does not end the message.

On the server, read the result of each model call:

```typescript
import { chat } from "@tanstack/ai";
import { openaiText } from "@tanstack/ai-openai";

const stream = chat({
  adapter: openaiText("gpt-6.1-sol"),
  messages: [{ role: "user", content: "Hello!" }],
  threadId: "thread-1",
});

for await (const chunk of stream) {
  if (chunk.type === "STEP_FINISHED") {
    const tanstack = chunk.metadata?.tanstack;
    console.log(chunk.stepName, tanstack?.finishReason, tanstack?.model);
  }
}
```

On the client, the same events reach `onChunk`:

```typescript
import { useChat, fetchServerSentEvents } from "@tanstack/ai-react";

const { messages } = useChat({
  connection: fetchServerSentEvents("/api/chat"),
  threadId: "support-chat",
  onChunk: (chunk) => {
    if (chunk.type === "STEP_STARTED") {
      console.log("Model call started:", chunk.stepName);
    }
  },
});
```

### Watch the messages as they change

Pass `events` to `StreamProcessor` to see the messages while the chunks arrive:

- `onMessagesChange` runs only when the messages change. A chunk that changes nothing does not call it, for example a loop-stopped `RUN_FINISHED` that comes a second time after a reconnect.
- `onStreamEnd` runs one time for each run. It gets the last assistant message that the chat shows. This is also true when a `MESSAGES_SNAPSHOT` replaced the streamed messages, for example at an interrupt.
- If the run wrote no assistant message, `onStreamEnd` does not run. For example, a blank answer is removed, so the answer of an earlier turn is last. `onStreamEnd` does not report that answer again.
- A `MESSAGES_SNAPSHOT` that comes with no run open loads the chat, as `setMessages` does. Its stream end does not run `onStreamEnd`.
- At the end of a run, an assistant message with only blank text is removed. A reload does not show it either. If the run failed, the message stays.

On the server:

```typescript
import { chat, StreamProcessor } from "@tanstack/ai";
import { openaiText } from "@tanstack/ai-openai";

const stream = chat({
  adapter: openaiText("gpt-6.1-sol"),
  messages: [{ role: "user", content: "Hello!" }],
  threadId: "thread-1",
});

const processor = new StreamProcessor({
  events: {
    onMessagesChange: (messages) => console.log(messages.length, "messages"),
    onStreamEnd: (message) => console.log("Last answer:", message.id),
  },
});
for await (const chunk of stream) {
  processor.processChunk(chunk);
}
processor.finalizeStream();
```

On the client, `useChat` uses the same rules. `onFinish` gets the message that `onStreamEnd` reports:

```typescript
import { useChat, fetchServerSentEvents } from "@tanstack/ai-react";

const { messages } = useChat({
  connection: fetchServerSentEvents("/api/chat"),
  threadId: "support-chat",
  onFinish: (message) => {
    console.log("Last answer:", message.id);
  },
});
```

### Subagent events

`SUBAGENT_STARTED`, `SUBAGENT_FINISHED`, and `SUBAGENT_ERROR` frame a child agent.

- The events of the child carry `subagentRunId`.
- A child that waits for an interrupt ends with `SUBAGENT_FINISHED` and `outcome: { type: 'suspended' }`.
- If a routed child fails, each sibling that waits gets `SUBAGENT_ERROR` with the message `Stopped`. Before that, its waiting tool call, if it has one, gets a cancelled `TOOL_CALL_RESULT`. Then the run ends with `RUN_ERROR`.
- In request messages, each message of the child carries `subagentRunId`.

See [Subagents](./subagents).

### Token usage

You want to know what a run cost. `RUN_FINISHED.usage.promptTokens` is the full input, cached tokens included. The cache parts are also on `promptTokensDetails`:

- `cachedTokens`: tokens read from the cache.
- `cacheWriteTokens`: tokens written to the cache.
- `cacheWrite1hTokens`: the part of `cacheWriteTokens` that is kept for 1 hour. Claude reports this field. A 1-hour write costs more than a 5-minute write.

To get the uncached part, subtract both:

```typescript
import type { TokenUsage } from "@tanstack/ai";

function uncachedTokens(usage: TokenUsage) {
  const read = usage.promptTokensDetails?.cachedTokens ?? 0;
  const written = usage.promptTokensDetails?.cacheWriteTokens ?? 0;
  return usage.promptTokens - read - written;
}
```

### Rate limits

You got a 429 and want to know how long to wait. If the provider sends a `retry-after-ms` or `retry-after` header, the `RUN_ERROR` has the wait in `metadata.tanstack.retryAfterMs`, in milliseconds.

These adapters set it:

- The Anthropic adapter.
- The adapters built on `@tanstack/openai-base`, for example OpenAI, Grok, and Groq.
- The OpenRouter adapter, for [an error in the stream](../adapters/openrouter-advanced#retry-an-error-in-the-stream). That value is the backoff wait of the adapter, not a wait from the provider.

On the server:

```typescript
import { chat } from "@tanstack/ai";
import { anthropicText } from "@tanstack/ai-anthropic";

const stream = chat({
  adapter: anthropicText("claude-sonnet-5-5"),
  messages: [{ role: "user", content: "Hello!" }],
  threadId: "thread-1",
});

for await (const chunk of stream) {
  if (chunk.type === "RUN_ERROR") {
    const waitMs = chunk.metadata?.tanstack?.retryAfterMs;
    console.log(waitMs === undefined ? "No wait sent" : `Retry in ${waitMs} ms`);
  }
}
```

The value also reaches the browser. On the client:

```typescript
import { useChat, fetchServerSentEvents } from "@tanstack/ai-react";

const { messages } = useChat({
  connection: fetchServerSentEvents("/api/chat"),
  threadId: "support-chat",
  onChunk: (chunk) => {
    if (chunk.type === "RUN_ERROR") {
      console.log(chunk.metadata?.tanstack?.retryAfterMs);
    }
  },
});
```

If there is no `retryAfterMs`, the provider sent no wait header. Pick your own backoff.

`await chat({ stream: false })`, `await chat({ outputSchema })`, and `await summarize()` reject with the same details. The `Error` keeps `retryAfterMs`, `errorType`, `requestId`, `rawEvent`, and `status` when the `RUN_ERROR` had them. `status` is the numeric HTTP status. `code` is a separate string.

- If the Anthropic SDK error has no `code`, the adapter sets `code` to the status string, for example `"529"`.
- If the SDK error has a body code, an adapter on `@tanstack/openai-base` sets `code` to that code, for example `rate_limit_exceeded`.

```typescript
import { chat } from "@tanstack/ai";
import { anthropicText } from "@tanstack/ai-anthropic";

try {
  await chat({
    adapter: anthropicText("claude-sonnet-5-5"),
    messages: [{ role: "user", content: "Hello!" }],
    threadId: "thread-1",
    stream: false,
  });
} catch (error) {
  if (
    error instanceof Error &&
    "status" in error &&
    error.status === 429 &&
    "retryAfterMs" in error &&
    typeof error.retryAfterMs === "number"
  ) {
    console.log(error.retryAfterMs);
  }
}
```

The provider SDKs also retry a 429 by themselves first. To handle every 429 yourself, set `maxRetries: 0` in the adapter config.

#### Let `chat()` retry for you

You do not have to wait and retry in your own code. Pass `retry`. Then `chat()` waits for the `retryAfterMs` time and calls the model again:

```typescript
import { chat } from "@tanstack/ai";
import { anthropicText } from "@tanstack/ai-anthropic";

const stream = chat({
  adapter: anthropicText("claude-sonnet-5-5"),
  messages: [{ role: "user", content: "Hello!" }],
  threadId: "thread-1",
  retry: { maxRetries: 3, maxWaitMs: 30_000 },
});
```

`chat()` retries only when all of these are true:

- The `RUN_ERROR` has a wait time (`metadata.tanstack.retryAfterMs`). Only the adapters named above set it.
- The wait time is at most `maxWaitMs` (default 60 000). For a longer wait time, you get the `RUN_ERROR`.
- The call streamed no output, so no text repeats.

Limits:

- `maxRetries` is the limit for each model call, not for the full run.
- The provider SDK retries a 429 first, then `chat()` retries. To count only the `chat()` retries, set `maxRetries: 0` in the adapter config.
- With `outputSchema`, `chat()` does not retry the structured-output call.
- An abort stops the wait immediately. You then get the `RUN_ERROR`.

On a serverless route, a long wait keeps the request open. If your host has a short time limit, keep `maxWaitMs` low. Then retry the longer wait times from the client.

### Read the provider error type and request id

You got a `RUN_ERROR` and want to know why the provider failed, or you want to send the request id to the provider support. Read `metadata.tanstack` on the `RUN_ERROR`:

- `errorType`: the error type from the provider, for example `overloaded_error` or `rate_limit_exceeded`. A string of at most 128 characters.
- `requestId`: the id of the failed request, from the SDK error or the `request-id` / `x-request-id` header.

`status` is the numeric HTTP status. `code` is a separate string.

- If the Anthropic SDK error has no `code`, the adapter sets `code` to the status string, for example `"529"`.
- If the SDK error has a body code, an adapter on `@tanstack/openai-base` sets `code` to that code, for example `rate_limit_exceeded`. Separate structured-output requests (`structuredOutputStream`) set `status`, `retryAfterMs`, `errorType`, and `requestId` too. Streamed runs put them on `RUN_ERROR` `metadata.tanstack`, and awaited runs put them on the rejected `Error`.
- When a Mistral chat request gets a non-2xx HTTP response, the Mistral adapter sets `status`. When the response body is a JSON object or array, the `rawEvent` of the `RUN_ERROR` is that body. `errorType` is set when the body has a valid `type`, for example `rate_limited`.
- The Gemini adapter sets `status` when the failed request's error carries one. This applies to chat, structured output, agentic video and the experimental Interactions adapter.
  - Chat and structured output: the HTTP status, or the `code` of an error chunk in the response stream. With `httpOptions.retryOptions` set, the client throws a plain error for a failed response, so `status` is not set.
  - Interactions and agentic video: the HTTP status, also after the client's own retries. An `error` event inside the stream sets `code`, not `status`.
- When an Ollama chat or structured output request gets a non-2xx HTTP response, the Ollama adapter sets `status`.
- When the OpenRouter client reports a 4xx or 5xx error, both chat adapters set `status` and default `code` to the status string. A context overflow keeps `code` as `"context_overflow"` and `status` as `400`. This includes structured output. The Responses adapter sets `errorType` from the `error_type` of a `response.failed` event.
- For an AWS SDK service exception, the Bedrock Converse adapter sets `errorType` to the exception name, for example `ValidationException`, and reads `status` and `requestId` from the exception's `$metadata`. This applies to chat and to structured output.

On the server:

```typescript
import { chat } from "@tanstack/ai";
import { anthropicText } from "@tanstack/ai-anthropic";

const stream = chat({
  adapter: anthropicText("claude-sonnet-5-5"),
  messages: [{ role: "user", content: "Hello!" }],
  threadId: "thread-1",
});

for await (const chunk of stream) {
  if (chunk.type === "RUN_ERROR") {
    const tanstack = chunk.metadata?.tanstack;
    console.log(chunk.code, tanstack?.errorType, tanstack?.requestId);
    // "529" "overloaded_error" "req_011..."
  }
}
```

On the client:

```typescript
import { useChat, fetchServerSentEvents } from "@tanstack/ai-react";

const { messages } = useChat({
  connection: fetchServerSentEvents("/api/chat"),
  threadId: "support-chat",
  onChunk: (chunk) => {
    if (chunk.type === "RUN_ERROR") {
      const tanstack = chunk.metadata?.tanstack;
      console.log(tanstack?.errorType, tanstack?.requestId);
    }
  },
});
```

### Read the provider response identity

You want to find a reply in the logs of the provider, or see which model really answered. Read `metadata.tanstack` on `RUN_FINISHED`:

- `responseId`: the generation id from the provider, when it sends one.
- `model`: the model that the provider says it used. It can be different from the model that you asked for.
- `source`: `{ provider, api, model }` for the call. Here `model` is the one that you asked for.

On the server:

```typescript
import { chat } from "@tanstack/ai";
import { anthropicText } from "@tanstack/ai-anthropic";

const stream = chat({
  adapter: anthropicText("claude-sonnet-5-5"),
  messages: [{ role: "user", content: "Hello!" }],
  threadId: "thread-1",
});

for await (const chunk of stream) {
  if (chunk.type === "RUN_FINISHED") {
    const tanstack = chunk.metadata?.tanstack;
    console.log(tanstack?.responseId, tanstack?.model, tanstack?.source);
  }
}
```

The same fields land on each assistant message. `StreamProcessor` merges the metadata of `RUN_FINISHED` and `RUN_ERROR` into the messages of that model call. A failed call also gets `stopReason: "error"`, and a stopped call gets `stopReason: "aborted"`.

On the client:

```typescript
import { useChat, fetchServerSentEvents } from "@tanstack/ai-react";

const { messages } = useChat({
  connection: fetchServerSentEvents("/api/chat"),
  threadId: "support-chat",
});

for (const message of messages) {
  const tanstack = message.metadata?.tanstack;
  console.log(tanstack?.responseId, tanstack?.source, tanstack?.stopReason);
}
```

If there is no `responseId`, the provider sent no generation id. The adapter never fills it with an HTTP request id.
