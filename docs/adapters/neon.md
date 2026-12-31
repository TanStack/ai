---
title: Neon AI Gateway
id: neon-adapter
description: "Call Claude, GPT, Gemini, and open models with one Neon credential through the Neon AI Gateway. Use @tanstack/ai-neon for chat, summaries, embeddings, images, and decisions."
keywords:
  - tanstack ai
  - neon
  - ai gateway
  - adapter
  - claude
  - gemini
  - embeddings
  - pgvector
---

Call `neonText("claude-fable-5-2")` to chat with Claude through Neon AI Gateway. You can use the same Neon credential for every model your branch can access.

## Installation

<!-- ::start:tabs variant="package-manager" mode="install" -->

react: @tanstack/ai-neon
vue: @tanstack/ai-neon
solid: @tanstack/ai-neon
svelte: @tanstack/ai-neon
preact: @tanstack/ai-neon
angular: @tanstack/ai-neon
vanilla: @tanstack/ai-neon
octane: @tanstack/ai-neon

<!-- ::end:tabs -->

## Auth

The adapter reads two variables:

- `NEON_AI_GATEWAY_TOKEN`: the Neon credential (`nt_live_...`).
- `NEON_AI_GATEWAY_BASE_URL`: the gateway host of your branch, with no path.

`neon env pull` writes both to `.env`. A deployed Neon Function gets both automatically.

```bash
NEON_AI_GATEWAY_TOKEN=nt_live_...
NEON_AI_GATEWAY_BASE_URL=https://br-winter-pond-aptw82ef-api.ai.c-2.us-east-2.aws.neon.tech
```

You can also pass the token to a `create*` factory. `baseURL` is the same bare host:

```typescript
import { createNeonText } from "@tanstack/ai-neon"

const adapter = createNeonText("claude-fable-5-2", process.env.NEON_AI_GATEWAY_TOKEN!, {
  baseURL: process.env.NEON_AI_GATEWAY_BASE_URL,
})
```

## Chat

Model ids are the catalog ids, with no provider prefix.

**Server.** An endpoint that streams the reply over SSE:

```typescript
import {
  chat,
  chatParamsFromRequest,
  toServerSentEventsResponse,
} from "@tanstack/ai"
import { neonText } from "@tanstack/ai-neon"

export async function POST(request: Request) {
  const { messages, threadId, runId } = await chatParamsFromRequest(request)

  const stream = chat({
    adapter: neonText("claude-fable-5-2"),
    messages,
    threadId,
    runId,
  })

  return toServerSentEventsResponse(stream)
}
```

**Client.** The same `useChat` hook as every other provider:

```tsx
import { useState } from "react"
import { fetchServerSentEvents, useChat } from "@tanstack/ai-react"

export function Chat() {
  const [input, setInput] = useState("")

  const { messages, sendMessage, isLoading } = useChat({
    connection: fetchServerSentEvents("/api/chat"),
    threadId: "support-chat",
  })

  return (
    <div>
      {messages.map((message) => (
        <div key={message.id}>
          <strong>{message.role}</strong>
          {message.parts.map((part, index) =>
            part.type === "text" ? <p key={index}>{part.content}</p> : null,
          )}
        </div>
      ))}

      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (!input.trim() || isLoading) return
          sendMessage(input)
          setInput("")
        }}
      >
        <input value={input} onChange={(event) => setInput(event.target.value)} />
        <button type="submit" disabled={isLoading}>
          Send
        </button>
      </form>
    </div>
  )
}
```

To change the model, change the id. The rest of the code stays the same.

## Which endpoint each model uses

The gateway has one endpoint per API style. `neonText` sends each model to the endpoint that serves it best:

| Models | Endpoint | What you get |
| --- | --- | --- |
| Models in `NEON_ANTHROPIC_MODELS` | `/anthropic/v1/messages` | [Anthropic model options](./anthropic) |
| `gpt-5-3-codex`, `gpt-5-5-pro` | `/openai/v1/responses` | The OpenAI Responses API, the only API that serves these models |
| Other chat models, such as `gemini-4-neon` and `kimi-k3-1-pro` | `/v1/chat/completions` | Chat Completions |

Chat Completions accepts text and images through this adapter. For documents, use Claude or a GPT model with `api: "responses"`. Audio and video inputs are not supported.

Other GPT models can also use the Responses API. Pass `{ api: "responses" }`:

```typescript
import { chat } from "@tanstack/ai"
import { neonText } from "@tanstack/ai-neon"

const stream = chat({
  adapter: neonText("gpt-6-1-terra", { api: "responses" }),
  messages: [{ role: "user", content: "Hello" }],
  threadId: "thread-1",
})
```

`NEON_RESPONSES_MODELS` lists the models that take `api: "responses"`. TypeScript rejects it for any other model.

Need a header on each request, or a log of each model call? The chat adapters on this page support [`wrapFetch`](../advanced/middleware#change-the-http-requests-of-a-call).

## Reasoning

Set `reasoning` on `chat()`. The types take the levels of each model:

```typescript
import { chat } from "@tanstack/ai"
import { neonText } from "@tanstack/ai-neon"

const stream = chat({
  adapter: neonText("gemini-4-carbon"),
  messages: [{ role: "user", content: "Plan a database migration." }],
  threadId: "thread-1",
  reasoning: "high",
})
```

- Chat Completions sends `reasoning_effort`. Responses sends `reasoning.effort`. Neither takes `budgetTokens`.
- Claude takes the same levels as on [Anthropic](./anthropic#reasoning), and older Claude models also take `budgetTokens`.

## Embeddings

Embed text with the same credential. Then keep the vectors in your branch, next to the rows they describe:

```typescript
import { embed } from "@tanstack/ai"
import { neonEmbedding } from "@tanstack/ai-neon"

const result = await embed({
  adapter: neonEmbedding("qwen3-embedding-0-6b"),
  input: ["Neon branches a database like code."],
})

console.log(result.embeddings[0]?.vector.length) // 1024
```

All three embedding models (`qwen3-embedding-0-6b`, `gte-large-en`, `bge-large-en`) return 1024 numbers. A pgvector column of the same size stores them:

```sql
CREATE EXTENSION IF NOT EXISTS vector;
CREATE TABLE documents (id serial PRIMARY KEY, body text, embedding vector(1024));
```

## Summarize

```typescript
import { summarize } from "@tanstack/ai"
import { neonSummarize } from "@tanstack/ai-neon"

const result = await summarize({
  adapter: neonSummarize("gpt-6-1-terra"),
  threadId: "thread-1",
  text: "The Fender Stratocaster is a versatile electric guitar.",
  maxLength: 60,
})
```

Summarize uses the same endpoint and route options as `neonText` for the model. With `api: "responses"`, `modelOptions` accepts Responses options such as `max_output_tokens`.

## Generate an image

Use `neonImage` with [`generateImage()`](../media/image-generation) to get the image bytes from Gemini. The prompt can include text and reference images.

```typescript
import { generateImage } from "@tanstack/ai"
import { neonImage } from "@tanstack/ai-neon"

const result = await generateImage({
  adapter: neonImage("gemini-nano-banana-2-1"),
  threadId: "illustration",
  prompt: "Draw a robin on a branch in black ink.",
})

console.log(result.images[0]?.b64Json)
```

[Neon Chat Completions](https://neon.com/docs/ai-gateway/recipes/image-generation#gemini-image-generation) returns a 1K image. Request one image per call. Omit `size`.

## Decisions

Use `neonDecider` with [`decide()`](../evaluate/evaluate) to ask Jev or OpenJev a question about your data.

```typescript
import { boolean, decide } from "@tanstack/ai"
import { neonDecider } from "@tanstack/ai-neon"

const result = await decide({
  adapter: neonDecider("typesafeai-jev-1-14-0"),
  state: "Please refund the second charge.",
  questions: {
    refund: boolean({ instructions: "Does the customer want a refund?" }),
  },
})

console.log(result.refund.value, result.refund.probability)
```

For OpenJev, pass `openjev-qwen35-4b` to `neonDecider`. Both models use the [System One endpoint](https://neon.com/docs/ai-gateway/decisions).

## Models

Pass a model ID from the list for your adapter. TypeScript checks the ID for you.

| Adapter | Model IDs |
| --- | --- |
| `neonText` and `neonSummarize` | `NEON_CHAT_MODELS` |
| `neonEmbedding` | `NEON_EMBEDDING_MODELS` |
| `neonImage` | `NEON_IMAGE_MODELS` |
| `neonDecider` | `NEON_EVALUATE_MODELS` |

Use `neonImage` for models that return images directly. Chat models that can call the Responses image generation tool stay in `NEON_CHAT_MODELS`.

`NEON_ANTHROPIC_MODELS` lists the chat models that use the Anthropic endpoint.

The lists come from the [Neon model catalog](https://neon.com/models). To check which models your branch can call, run this command.

```bash
curl "$NEON_AI_GATEWAY_BASE_URL/v1/models" \
  -H "Authorization: Bearer $NEON_AI_GATEWAY_TOKEN"
```

A model with `"enabled": false` in that list is in the catalog, but your account cannot call it yet.

## Errors

- `401`: the token is missing, wrong, or revoked.
- `403 credential not authorized for ai gateway`: the credential has no `ai_gateway:invoke` scope. Make a new credential with that scope.
- `403 model requires a verified account`: request access to the model on the AI Gateway page of your branch in the Neon Console.
- `429`: your account quota or the upstream provider limit is reached. The response has a `Retry-After` header.

The gateway needs a paid Neon plan and a project in a supported region. See [Neon AI Gateway](https://neon.com/docs/ai-gateway/overview) for regions, pricing, and limits.
