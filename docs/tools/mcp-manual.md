---
title: "Manual MCP: typed tools, resources & prompts"
id: mcp-manual
order: 10
description: "Spread typed MCP tools into chat(), add MCP resources and prompts to the conversation, and stop MCP tool calls when a run aborts."
keywords:
  - tanstack ai
  - mcp
  - model context protocol
  - mcp resources
  - mcp prompts
  - mcpResourceToContentPart
  - mcpPromptToMessages
  - cancellation
  - abortController
---

Call the MCP client yourself when you need typed tool arguments, resources, or prompts. Pass the results into `chat()`.

On this path, you own the client and you close it. If you only need tools, and you want `chat()` to close the client, use [Managed MCP with chat()](./mcp-managed).

## Quick setup: typed tools

1. Describe the tool with `toolDefinition()`. The `name` must match the tool name on the server.
2. Pass the definition to `mcp.tools([...])`, and spread the result into `tools`.
3. Close the client in a middleware hook.

```ts ignore
// src/routes/api.chat.ts
import { createFileRoute } from '@tanstack/react-router'
import { chat, toServerSentEventsResponse, toolDefinition } from '@tanstack/ai'
import { openaiText } from '@tanstack/ai-openai'
import { createMCPClient } from '@tanstack/ai-mcp'
import { z } from 'zod'

const searchDef = toolDefinition({
  name: 'search',
  description: 'Search for items',
  inputSchema: z.object({ query: z.string() }),
  outputSchema: z.array(z.object({ id: z.string(), title: z.string() })),
})

export const Route = createFileRoute('/api/chat')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { messages, threadId } = await request.json()

        const mcp = await createMCPClient({
          transport: { type: 'http', url: process.env.MCP_URL! },
        })

        const stream = chat({
          adapter: openaiText('gpt-6.1-sol'),
          messages,
          threadId,
          // Typed MCP tools, merged with any other tools you pass
          tools: [...(await mcp.tools([searchDef]))],
          // Close after the run ends. Tools run while the response streams.
          middleware: [
            {
              name: 'mcp-close',
              onFinish: () => mcp.close(),
              onAbort: () => mcp.close(),
              onError: () => mcp.close(),
            },
          ],
        })

        return toServerSentEventsResponse(stream)
      },
    },
  },
})
```

The `search` tool now has the argument type `{ query: string }`, and Zod checks the arguments at runtime.

## How it works

- `mcp.tools([searchDef])` returns only the tools that you name. If a name is not on the server, it throws `MCPToolNotFoundError`. See [Mode 2: explicit definitions](./mcp-advanced#mode-2-explicit-definitions).
- `chat()` runs tools while the response streams. If you close the client in a `finally` around the `return`, the client closes before the tools run, and the tool calls fail.
- After the run, exactly one of `onFinish`, `onAbort`, or `onError` runs. So a middleware hook is the safe place for `close()`.

## Server instructions

A server can send instructions that tell the model how to use its tools. Put them in the system prompt, so the model reads them before it calls a tool.

Read them from `mcp.instructions` after connect. The value is `undefined` when the server sends none. The name and version of the server are in `mcp.serverInfo`.

```ts
import { chat } from '@tanstack/ai'
import { openaiText } from '@tanstack/ai-openai'
import { createMCPClient } from '@tanstack/ai-mcp'

const mcp = await createMCPClient({
  transport: { type: 'http', url: process.env.MCP_URL! },
})

const stream = chat({
  adapter: openaiText('gpt-6.1-sol'),
  messages: [{ role: 'user', content: 'What is the weather in Paris?' }],
  threadId: 'thread-1',
  systemPrompts: mcp.instructions ? [mcp.instructions] : [],
  tools: await mcp.tools(),
})
```

In a [multi-server pool](./mcp-advanced#per-server-access), each client has its own value: `pool.clients.github!.instructions`.

## Extension methods

A server can serve an [MCP extension](https://modelcontextprotocol.io/extensions/overview), with methods that `MCPClient` has no helper for. Call them with `mcp.request`. It takes the same arguments as the SDK `Client.request`, and it uses the client's `requestOptions`.

1. Declare the extension in `clientOptions.capabilities.extensions`. The spec asks both sides to list the extensions they support, and a server can change what it sends based on this list.
2. After connect, look for the extension in `mcp.capabilities.extensions`.
3. Call the method. For a method that is not in the MCP spec, pass a result schema as the second argument.

```ts
import { createMCPClient } from '@tanstack/ai-mcp'
import { z } from 'zod'

const mcp = await createMCPClient({
  transport: { type: 'http', url: process.env.MCP_URL! },
  clientOptions: {
    capabilities: { extensions: { 'com.example/notes': {} } },
  },
})

const extensions = mcp.capabilities.extensions
if (
  typeof extensions === 'object' &&
  extensions !== null &&
  'com.example/notes' in extensions
) {
  const notes = await mcp.request(
    { method: 'notes/count', params: {} },
    z.object({ count: z.number() }),
  )
  console.log(notes.count)
}
```

To serve an extension, see [Serve an MCP extension](../mcp/server#serve-an-mcp-extension).

## Skip the discover request

On protocol `2026-07-28`, the client sends `server/discover` when it connects. Some hosts open a new connection for each request. They pay for that round trip each time.

Save the result per user or token, then pass it back as `prior`:

```ts
import { createMCPClient } from '@tanstack/ai-mcp'
import type { DiscoverResult } from '@tanstack/ai-mcp'

const MAX_AGE_MS = 5 * 60_000
const saved = new Map<string, { discover: DiscoverResult; savedAt: number }>()

export async function connect(token: string) {
  const hit = saved.get(token)
  const fresh = hit !== undefined && Date.now() - hit.savedAt < MAX_AGE_MS
  const mcp = await createMCPClient({
    transport: {
      type: 'http',
      url: process.env.MCP_URL!,
      headers: { Authorization: `Bearer ${token}` },
    },
    prior: fresh ? { kind: 'modern', discover: hit.discover } : undefined,
  })
  const discover = mcp.getDiscoverResult()
  if (!fresh && discover) saved.set(token, { discover, savedAt: Date.now() })
  return mcp
}
```

- `getDiscoverResult()` returns the `server/discover` result of the connection. It is `undefined` when the server speaks protocol `2025-11-25`.
- The result is plain JSON, so you can keep it in a cache or a database.
- Do not share a saved result between users. The spec treats it as private to one authorization context. See [Caching](https://modelcontextprotocol.io/specification/2026-07-28/server/utilities/caching).
- You decide how long to keep it. A stale result fails on the first request after connect, not on connect.
- With `prior`, connect sends no request. A server that is down, or a token that is no longer valid, fails on the first call.

## Resources

MCP resources are documents that the server exposes: files, database records, web pages. Read one and add it to a message as content parts:

```ts
import { chat } from '@tanstack/ai'
import { openaiText } from '@tanstack/ai-openai'
import { createMCPClient, mcpResourceToContentPart } from '@tanstack/ai-mcp'

const mcp = await createMCPClient({
  transport: { type: 'http', url: process.env.MCP_URL! },
})

const resources = await mcp.resources()
// resources: Array<{ uri: string; name: string; ... }>

const readResult = await mcp.readResource(resources[0]!.uri)
const parts = readResult.contents
  .map((block) => mcpResourceToContentPart(block))
  .filter((part) => part !== null)

// Add the resource to a user message
const stream = chat({
  adapter: openaiText('gpt-6.1-sol'),
  messages: [
    {
      role: 'user',
      content: [
        ...parts,
        { type: 'text', content: 'Summarize the above document.' },
      ],
    },
  ],
  threadId: 'thread-1',
})
```

`mcpResourceToContentPart` maps each MCP content block to a `ContentPart`:

| MCP content block | `ContentPart` |
|---|---|
| Has a `text` field | `{ type: 'text', content: text }` |
| Has a `blob` + `image/*` | `{ type: 'image', source: { type: 'data', ... } }` |
| Has a `blob` + `audio/*` | `{ type: 'audio', source: { type: 'data', ... } }` |
| Has a `blob` + `text/*` | `{ type: 'text', content: decoded }` |
| Has a `blob` whose type is `application/pdf` | `{ type: 'document', source: { type: 'data', ... } }` |
| No `text` field, or a blob with an unknown type | text placeholder, or `onReject: 'omit'` or `'throw'` |

A parameter after `;` is ignored, so `application/pdf;charset=binary` is a PDF.

To attach resources inside `chat({ mcp })` without this manual step, see [Attach MCP resources and prompts](./mcp-context).

### Resource templates

```ts
import { createMCPClient } from '@tanstack/ai-mcp'

const mcp = await createMCPClient({
  transport: { type: 'http', url: process.env.MCP_URL! },
})
const templates = await mcp.resourceTemplates()
// templates: Array<ResourceTemplate>
```

## Prompts

MCP prompts are message templates that the server exposes. Get a prompt, change it to `ModelMessage[]` with `mcpPromptToMessages`, and put it at the start of the conversation:

```ts ignore
import { createFileRoute } from '@tanstack/react-router'
import { chat, toServerSentEventsResponse } from '@tanstack/ai'
import { openaiText } from '@tanstack/ai-openai'
import { createMCPClient, mcpPromptToMessages } from '@tanstack/ai-mcp'

export const Route = createFileRoute('/api/chat')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { messages, threadId } = await request.json()

        const mcp = await createMCPClient({
          transport: { type: 'http', url: process.env.MCP_URL! },
        })

        try {
          // List all available prompts on the server
          const available = await mcp.prompts()
          // available: Array<{ name: string; description?: string; arguments?: ... }>

          // Get one prompt, and fill its template arguments
          const prompt = await mcp.getPrompt('summarize', { language: 'english' })

          const stream = chat({
            adapter: openaiText('gpt-6.1-sol'),
            messages: [
              // Start the conversation with the prompt messages of the server
              ...mcpPromptToMessages(prompt),
              // Then add the messages of the user
              ...messages,
            ],
            threadId,
          })

          return toServerSentEventsResponse(stream)
        } finally {
          // Safe here: all MCP calls (prompts/getPrompt) completed before chat()
          // started, and no MCP tools go to the run. If you also spread
          // MCP tools into `tools`, close in a middleware hook instead
          // (see "Quick setup: typed tools" above).
          await mcp.close()
        }
      },
    },
  },
})
```

`getPrompt(name, args?)` takes an optional `args` of type `Record<string, string>`. It fills the template variables of the prompt.

`mcpPromptToMessages` maps each MCP prompt message to a `ModelMessage`:

| MCP prompt message | `ModelMessage` |
|---|---|
| `role === 'assistant'` | `{ role: 'assistant', content: text }` |
| Any other role | `{ role: 'user', content: text }` |
| Content that is not text | throws `MCP prompt message has no text` |

## Refresh a list

Pass a callback to `createMCPClient` to hear about [list changes](../mcp/server#publish-list-changes). The client opens one `subscriptions/listen` stream for the supported lists on spec 2026.

| Server publishes | Client callback | Fetch the current list |
| --- | --- | --- |
| `'tools'` | `onToolListChanged` | `mcp.tools()` |
| `'resources'` | `onResourceListChanged` | `mcp.resources()` |
| `'prompts'` | `onPromptListChanged` | `mcp.prompts()` |

If the server reports tool changes, the client listens for them to clear its tool cache. Resource and prompt subscriptions require the matching callback.

This example waits for one tool change. Call `enableCount()` on the [example server](../mcp/server#publish-list-changes) after the first list appears.

```ts
import { createMCPClient } from '@tanstack/ai-mcp'

let onToolListChanged = () => {}
const changed = new Promise<void>((resolve) => {
  onToolListChanged = resolve
})
const mcp = await createMCPClient({
  transport: { type: 'http', url: 'http://localhost:3000/api/mcp' },
  onToolListChanged,
})

try {
  console.log(await mcp.tools())
  await changed
  console.log(await mcp.tools())
} finally {
  await mcp.close()
}
```

The second list includes `count_notes`. The call to `close()` ends the subscription.

## Send request context

Pass `meta` to `callTool`, `readResource`, or `getPrompt`. The client sends it as the `_meta` of that request, so the MCP server knows who calls:

```ts
import { createMCPClient } from '@tanstack/ai-mcp'

const mcp = await createMCPClient({
  transport: { type: 'http', url: process.env.MCP_URL! },
})

const meta = { 'acme.com/tenantId': 'tenant-42', 'acme.com/traceId': 'trace-7' }

const result = await mcp.callTool('search', { query: 'invoices' }, { meta })
const doc = await mcp.readResource('docs://handbook', { meta })
const prompt = await mcp.getPrompt('summarize', { language: 'english' }, { meta })
console.log(result.content, doc.contents, prompt.messages)
```

`meta` goes on that one request only. The client sends no `_meta` with `tools/list`, `resources/list`, or `prompts/list`.

A tool on a `createMCPServer` server reads it as `ctx.meta`. See [Read the request meta in a tool](../mcp/server#read-the-request-meta-in-a-tool).

On a `createMCPClients` pool, `readResource(uri, { serverId, meta })` reads only from the server with that config key. The other servers do not get the `_meta`.

### Context for tools that you pass to chat()

Set `requestMeta` on `tools()`. Each call of the returned tools runs the hook and sends its result as `_meta`. Call `tools()` once for each request, so the hook stays with that request:

```ts
import {
  chat,
  chatParamsFromRequest,
  toServerSentEventsResponse,
} from '@tanstack/ai'
import { openaiText } from '@tanstack/ai-openai'
import { createMCPClient } from '@tanstack/ai-mcp'

// Made once when the module loads. All requests share it.
const mcp = await createMCPClient({
  transport: { type: 'http', url: process.env.MCP_URL! },
})

export async function POST(request: Request) {
  const { messages, threadId, runId } = await chatParamsFromRequest(request)
  // Your auth gateway sets this header after it checks the user.
  const tenantId = request.headers.get('x-tenant-id')

  // New tools for this request. Each tool call sends this tenant.
  const tools = await mcp.tools({
    requestMeta: () => ({ 'acme.com/tenantId': tenantId }),
  })

  const stream = chat({
    adapter: openaiText('gpt-6.1-sol'),
    messages,
    threadId,
    runId,
    tools,
  })

  return toServerSentEventsResponse(stream)
}
```

With typed tools, pass the options second: `mcp.tools([searchDef], { requestMeta })`. For what the hook gets and which keys the client removes, see [Send request context to MCP servers](./mcp-managed#send-request-context-to-mcp-servers).

## Cancellation

A chat run can stop, for example when the user leaves the page or an `AbortController` fires. Then TanStack AI stops the wait for MCP tool calls in progress. The abort signal of the run goes to the execute function of each tool in `ToolExecutionContext.abortSignal`.

- For a normal `callTool` request, the signal aborts the request.
- For a task-required tool, it stops the local task stream. Then it sends a best-effort `tasks/cancel` for a remote task that the server already made.

```ts
import { chat } from '@tanstack/ai'
import { openaiText } from '@tanstack/ai-openai'
import { createMCPClient } from '@tanstack/ai-mcp'

const messages = [{ role: 'user' as const, content: 'Hello' }]

const mcp = await createMCPClient({
  transport: { type: 'http', url: process.env.MCP_URL! },
})
const controller = new AbortController()

const stream = chat({
  adapter: openaiText('gpt-6.1-sol'),
  messages,
  threadId: 'thread-1',
  tools: await mcp.tools(),
  abortController: controller,
})

// Stop the run and the wait for MCP tool calls in progress:
controller.abort()
```

Outside a chat run, pass `signal` to a client call yourself. Each of these calls takes it:

```ts
import { createMCPClient } from '@tanstack/ai-mcp'

const controller = new AbortController()
const { signal } = controller

const mcp = await createMCPClient({
  transport: { type: 'http', url: process.env.MCP_URL! },
  signal, // cancels the connect only
})

const tools = await mcp.tools({ signal })
const resources = await mcp.resources({ signal })
const prompts = await mcp.prompts({ signal })
console.log(tools.length, resources.length, prompts.length)
```

`readResource(uri, { signal })`, `resourceTemplates({ signal })`, and `getPrompt(name, args, { signal })` take it too. The client sends the signal to the MCP SDK, which sends `notifications/cancelled` to the server.

## Full server and client example

This TanStack Start route connects to two MCP servers and streams the response to the browser.

Server route (`src/routes/api.chat.ts`):

```ts ignore
import { createFileRoute } from '@tanstack/react-router'
import { chat, toServerSentEventsResponse } from '@tanstack/ai'
import { openaiText } from '@tanstack/ai-openai'
import { createMCPClients } from '@tanstack/ai-mcp'

export const Route = createFileRoute('/api/chat')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const body = await request.json()

        if (typeof body !== 'object' || body === null || !Array.isArray(body.messages)) {
          return new Response('Bad request', { status: 400 })
        }

        const pool = await createMCPClients({
          github: {
            transport: {
              type: 'http',
              url: process.env.GITHUB_MCP_URL!,
              headers: { Authorization: `Bearer ${process.env.GITHUB_MCP_TOKEN}` },
            },
          },
          linear: {
            transport: {
              type: 'http',
              url: process.env.LINEAR_MCP_URL!,
              headers: { Authorization: `Bearer ${process.env.LINEAR_MCP_TOKEN}` },
            },
          },
        })

        const stream = chat({
          adapter: openaiText('gpt-6.1-sol'),
          messages: body.messages,
          threadId: body.threadId,
          tools: await pool.tools(),
          // Close after the run ends. Tools run while the response streams.
          middleware: [
            {
              name: 'mcp-close',
              onFinish: () => pool.close(),
              onAbort: () => pool.close(),
              onError: () => pool.close(),
            },
          ],
        })

        return toServerSentEventsResponse(stream)
      },
    },
  },
})
```

Client component (`src/components/Chat.tsx`):

```tsx
import { useChat } from '@tanstack/ai-react'
import { fetchServerSentEvents } from '@tanstack/ai-client'

const chatOptions = {
  connection: fetchServerSentEvents('/api/chat'),
  threadId: 'support-chat',
}

export function Chat() {
  const { messages, sendMessage, status } = useChat(chatOptions)

  return (
    <div>
      <ul>
        {messages.map((m) => (
          <li key={m.id}>
            <strong>{m.role}:</strong>{' '}
            {m.parts.find((p) => p.type === 'text')?.content}
          </li>
        ))}
      </ul>
      <button
        onClick={() => sendMessage({ content: 'List my open GitHub issues' })}
        disabled={status === 'streaming'}
      >
        Ask
      </button>
    </div>
  )
}
```

Click **Ask**. The model calls the GitHub tools, and the answer streams into the list.

To check tool names at compile time too, see [MCP Type Generation](./mcp-codegen).
