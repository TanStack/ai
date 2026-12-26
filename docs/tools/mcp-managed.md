---
title: Managed MCP with chat()
id: mcp-managed
order: 9
description: "Pass MCP clients and pools to chat() in the mcp option. chat() finds their tools and closes the connections for you."
keywords:
  - tanstack ai
  - mcp
  - model context protocol
  - chat mcp
  - mcp clients
  - keep-alive
  - lazyTools
  - onDiscoveryError
  - toolFilter
  - needsApproval
  - requestMeta
  - result metadata
---

Pass MCP clients to `chat()` in the `mcp` option. `chat()` loads their tools and closes the clients when the run ends.

## Quick setup

1. Make a client in your chat route.
2. Pass it in `mcp.clients`.

```ts ignore
// src/routes/api.chat.ts
import { createFileRoute } from '@tanstack/react-router'
import { chat, toServerSentEventsResponse } from '@tanstack/ai'
import { openaiText } from '@tanstack/ai-openai'
import { createMCPClient } from '@tanstack/ai-mcp'

export const Route = createFileRoute('/api/chat')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { messages, threadId } = await request.json()

        const mcpClient = await createMCPClient({
          transport: {
            type: 'http',
            url: process.env.MCP_URL!,
            headers: { Authorization: `Bearer ${process.env.MCP_TOKEN}` },
          },
        })

        // chat() finds the tools of mcpClient and closes it when the run ends.
        const stream = chat({
          adapter: openaiText('gpt-6.1-sol'),
          messages,
          threadId,
          mcp: {
            clients: [mcpClient],
            // 'close' is the default. It is shown here so you can see it.
            connection: 'close',
          },
        })

        return toServerSentEventsResponse(stream)
      },
    },
  },
})
```

That is all. There is no `try/finally`. Your `useChat` code does not change.

## How it works

- Before the first model call, `chat()` calls `tools()` on each client at the same time and merges the results into one tool set. When you pass `abortController` to `chat()`, each `tools()` call gets its signal as `signal`.
- Tools from `mcp.clients` merge with any tools that you pass in `tools`. You can use both in one call.
- `connection: 'close'` (the default) closes each client when the run ends: on success, on error, and on abort.
- `connection: 'keep-alive'` never closes the clients. You own them.

> [!NOTE]
> Tools from `mcp` have arguments of type `unknown` at compile time. For Zod-validated, typed arguments, spread `await client.tools([toolDefinition(...)])` into `tools` yourself. See [Manual MCP](./mcp-manual) and [Three Modes of Type Safety](./mcp-advanced#three-modes-of-type-safety).

The samples below show only the client setup and the `chat()` call. They go into the same route as above.

## Multiple servers and pools

Pass any mix of `MCPClient` instances and `MCPClients` pools. A pool adds the config key as a prefix to the tool names of each server, so the names do not collide.

```ts
import { chat } from '@tanstack/ai'
import { openaiText } from '@tanstack/ai-openai'
import { createMCPClient, createMCPClients } from '@tanstack/ai-mcp'

const messages = [{ role: 'user' as const, content: 'Hello' }]

// A pool of two servers. Their tools get the prefixes "github_" and "linear_".
const githubLinearPool = await createMCPClients({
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

// A standalone client for an internal server
const internalClient = await createMCPClient({
  transport: { type: 'http', url: process.env.INTERNAL_MCP_URL! },
})

// The tools of all three servers merge: github_*, linear_*, and the internal tools
const stream = chat({
  adapter: openaiText('gpt-6.1-sol'),
  messages,
  threadId: 'thread-1',
  mcp: {
    clients: [githubLinearPool, internalClient],
    connection: 'close',
  },
})
```

## Limit which tools the model gets

`chat({ mcp })` sends every tool that each client finds. To hide tools, or to ask for approval, set `toolFilter` or `needsApproval` on the client. `chat()` uses the options of each client:

```ts
import { chat } from '@tanstack/ai'
import { openaiText } from '@tanstack/ai-openai'
import { createMCPClient, createMCPClients } from '@tanstack/ai-mcp'

const messages = [{ role: 'user' as const, content: 'Hello' }]

// One client: send only read-only tools
const github = await createMCPClient({
  transport: { type: 'http', url: process.env.GITHUB_MCP_URL! },
  toolFilter: (tool) => tool.annotations?.readOnlyHint === true,
})

// A pool: each server gets its own options
const pool = await createMCPClients({
  linear: {
    transport: { type: 'http', url: process.env.LINEAR_MCP_URL! },
    needsApproval: (tool) => tool.annotations?.readOnlyHint !== true,
  },
  docs: {
    transport: { type: 'http', url: process.env.DOCS_MCP_URL! },
    // Exactly these two tools, by server name
    toolFilter: ['search_docs', 'get_page'],
  },
})

const stream = chat({
  adapter: openaiText('gpt-6.1-sol'),
  messages,
  threadId: 'thread-1',
  mcp: { clients: [github, pool] },
})
```

A `toolFilter` list is strict. If the server has no tool with a listed name, or a name is listed twice, discovery fails:

- A single client throws `MCPToolFilterError`.
- A `createMCPClients` pool throws `MCPConnectionError`. Its `cause` is the `MCPToolFilterError`.

`chat()` handles this like any other [discovery failure](#handling-discovery-failures). By default, the run fails before the first model call.

> [!WARNING]
> The hints come from the server, and a compromised server can send false hints. For the trust rules and the list form, see [Limit and Gate Tools](./mcp-advanced#limit-and-gate-tools).

## Send request context to MCP servers

Set `requestMeta` on `chat({ mcp })`. `chat()` sends its result as `_meta` with each MCP tool call and each MCP Apps `ui://` read in this run.

Often the MCP server must know who calls: the tenant, the user, or the trace. A shared pool connects once, so its headers are the same for all requests. `_meta` goes with each request, on every transport.

```ts
import {
  chat,
  chatParamsFromRequest,
  toServerSentEventsResponse,
} from '@tanstack/ai'
import { openaiText } from '@tanstack/ai-openai'
import { createMCPClients } from '@tanstack/ai-mcp'

// Made once when the module loads. All requests share it.
const sharedPool = await createMCPClients({
  internal: { transport: { type: 'http', url: process.env.INTERNAL_MCP_URL! } },
  github: { transport: { type: 'http', url: process.env.GITHUB_MCP_URL! } },
})

export async function POST(request: Request) {
  const { messages, threadId, runId } = await chatParamsFromRequest(request)
  // Your auth gateway sets these headers after it checks the user.
  const tenantId = request.headers.get('x-tenant-id')
  const traceId = request.headers.get('x-trace-id')

  const stream = chat({
    adapter: openaiText('gpt-6.1-sol'),
    messages,
    threadId,
    runId,
    mcp: {
      clients: [sharedPool],
      connection: 'keep-alive',
      // Send the context to the internal server only
      requestMeta: ({ serverId }) =>
        serverId === 'internal'
          ? { 'acme.com/tenantId': tenantId, 'acme.com/traceId': traceId }
          : undefined,
    },
  })

  return toServerSentEventsResponse(stream)
}
```

Your `useChat` code does not change. For why the pool is made once, see [Keep connections warm](#keep-connections-warm).

How the hook works:

- It runs once for each MCP request, when the request starts. Tool discovery does not call it.
- It gets `method` and `serverId`. A `tools/call` also has `toolName` and `args`. A `resources/read` has `uri`. In a `createMCPClients` pool, `serverId` is the config key.
- Return `undefined` to send no `_meta`.
- The client removes the keys that MCP reserves: `progressToken`, and keys with a prefix like `io.modelcontextprotocol/` or `mcp.dev/`.
- If the hook throws, only that request fails. A tool call goes to the model as a tool error. A `ui://` read fails, and the message has no widget.

On the server, an MCP SDK request handler finds the object in `request.params._meta`.

`_meta` is not part of the [`toolCacheMiddleware`](../advanced/built-in-middleware#toolcachemiddleware) key. A cache hit sends no request, so the hook does not run. If tenants share one cache storage, put the tenant in `keyFn`:

```ts
import {
  toolCacheMiddleware,
  type ToolCacheStorage,
} from '@tanstack/ai/middlewares'

// Make the middleware in the route, with the tenant of the request
export function tenantToolCache(tenantId: string, storage: ToolCacheStorage) {
  return toolCacheMiddleware({
    storage,
    keyFn: (toolName, args) => JSON.stringify([tenantId, toolName, args]),
  })
}
```

## Read the result `_meta`

An MCP server can send `_meta` on a tool result, for example record ids or links for your UI. The model must not see that data. `chat()` copies the `_meta` keys into the [result metadata](./tool-result-metadata) of the tool call. Your UI reads them in `part.resultMetadata`, and the model never gets them.

- All `_meta` keys are copied, including keys with the `io.modelcontextprotocol/` prefix.
- A `tanstack` key is dropped, because that key is reserved.
- If `_meta` is missing or is not an object, the call has no result metadata.
- If the server returns `isError: true`, the error result keeps the `_meta`.

Tools that `chat()` finds from `mcp.clients` have no schema. Nothing checks their `_meta`, and it has no type. To type and check it, add `resultMetadataSchema` to a definition, and pass the definition to `client.tools([...])`:

```ts
import { toolDefinition } from '@tanstack/ai'
import { createMCPClient } from '@tanstack/ai-mcp'
import { z } from 'zod'

// The `name` must match the tool name on the MCP server.
export const searchDef = toolDefinition({
  name: 'search',
  description: 'Search for records',
  inputSchema: z.object({ query: z.string() }),
  resultMetadataSchema: z.object({
    recordIds: z.array(z.string()),
  }),
})

const mcpClient = await createMCPClient({
  transport: { type: 'http', url: process.env.MCP_URL! },
})

// Spread these into chat({ tools }). You close this client yourself.
export const searchTools = await mcpClient.tools([searchDef])
```

- When the server returns `_meta`, `chat()` checks it against the schema. A mismatch makes the tool call fail, and the metadata is dropped.
- When the check fails, the model gets only a short error. The validator details go to the server log.

In your client, pass `searchDef` to `useChat`. Then `part.resultMetadata` is typed as `{ recordIds: string[] }`:

```tsx
import { useChat, fetchServerSentEvents } from '@tanstack/ai-react'
import { toolDefinition } from '@tanstack/ai'
import { z } from 'zod'

// The same definition as on the server. In your app, import it from a
// shared file that does not create the MCP client.
const searchDef = toolDefinition({
  name: 'search',
  description: 'Search for records',
  inputSchema: z.object({ query: z.string() }),
  resultMetadataSchema: z.object({
    recordIds: z.array(z.string()),
  }),
})

export function SearchResults() {
  const { messages } = useChat({
    connection: fetchServerSentEvents('/api/chat'),
    threadId: 'search-chat',
    tools: [searchDef],
  })

  return (
    <ul>
      {messages.flatMap((message) =>
        message.parts.map((part) => {
          if (part.type !== 'tool-call' || part.name !== 'search') return null
          // part.resultMetadata is { recordIds: string[] } | undefined
          return (
            <li key={part.id}>{part.resultMetadata?.recordIds.join(', ')}</li>
          )
        }),
      )}
    </ul>
  )
}
```

To close the client, see [Manual MCP](./mcp-manual).

## Keep connections warm

A new MCP connection on each request adds latency. On a busy route, make the pool once at module level and pass `connection: 'keep-alive'`. Then `chat()` never closes the pool, and the next request uses the same connections.

Where you make the pool is important here, so this is a full route.

Server route (`src/routes/api.chat.ts`):

```ts ignore
import { createFileRoute } from '@tanstack/react-router'
import { chat, toServerSentEventsResponse } from '@tanstack/ai'
import { openaiText } from '@tanstack/ai-openai'
import { createMCPClients } from '@tanstack/ai-mcp'

// Made once when the module loads. All requests share it.
const sharedPool = await createMCPClients({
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

export const Route = createFileRoute('/api/chat')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { messages, threadId } = await request.json()

        // keep-alive: chat() never closes sharedPool. It stays warm for the next call.
        const stream = chat({
          adapter: openaiText('gpt-6.1-sol'),
          messages,
          threadId,
          mcp: {
            clients: [sharedPool],
            connection: 'keep-alive',
          },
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

## Lazy tool discovery

A server with dozens of tools makes the prompt big and expensive. Set `lazyTools: true` to send a tool schema only when the model asks for it:

```ts
import { chat } from '@tanstack/ai'
import { openaiText } from '@tanstack/ai-openai'
import { createMCPClient } from '@tanstack/ai-mcp'

const messages = [{ role: 'user' as const, content: 'Hello' }]

const mcpClient = await createMCPClient({
  transport: { type: 'http', url: process.env.LARGE_MCP_URL! },
})

const stream = chat({
  adapter: openaiText('gpt-6.1-sol'),
  messages,
  threadId: 'thread-1',
  mcp: {
    clients: [mcpClient],
    connection: 'close',
    // The tools are registered, but their schemas wait until the model asks
    lazyTools: true,
  },
})
```

`chat()` passes `lazyTools: true` to the `tools({ lazy: true })` call of each source. See [Lazy Tool Discovery](./lazy-tool-discovery) for how the model finds lazy tools. To use `{ lazy: true }` on `client.tools()` directly, see [Lazy Tool Discovery for MCP](./mcp-advanced#lazy-tool-discovery).

## Advanced

### Handling discovery failures

By default, if one source fails during discovery, `chat()` fails at once. With `connection: 'close'`, `chat()` first closes the sources that did connect. No connection stays open.

To see which server failed and why, open the **MCP** tab in the [devtools](../getting-started/devtools#mcp-servers).

Fail fast (the default):

```ts
import { chat } from '@tanstack/ai'
import { openaiText } from '@tanstack/ai-openai'
import { createMCPClient } from '@tanstack/ai-mcp'

const messages = [{ role: 'user' as const, content: 'Hello' }]

const mcpClient = await createMCPClient({
  transport: { type: 'http', url: process.env.MCP_URL! },
})

// If discovery fails, chat() throws before the first model call.
// mcpClient closes automatically (connection: 'close' is the default).
const stream = chat({
  adapter: openaiText('gpt-6.1-sol'),
  messages,
  threadId: 'thread-1',
  mcp: {
    clients: [mcpClient],
  },
})
```

Skip a flaky server and continue: use `onDiscoveryError` to log the error and return normally. `chat()` skips the failed source and runs with the tools of the other clients.

```ts
import { chat } from '@tanstack/ai'
import { openaiText } from '@tanstack/ai-openai'
import { createMCPClient } from '@tanstack/ai-mcp'

const messages = [{ role: 'user' as const, content: 'Hello' }]

const primaryClient = await createMCPClient({
  transport: { type: 'http', url: process.env.PRIMARY_MCP_URL! },
})

const optionalClient = await createMCPClient({
  transport: { type: 'http', url: process.env.OPTIONAL_MCP_URL! },
})

const stream = chat({
  adapter: openaiText('gpt-6.1-sol'),
  messages,
  threadId: 'thread-1',
  mcp: {
    clients: [primaryClient, optionalClient],
    connection: 'close',
    onDiscoveryError(error, source) {
      // Log the failure, and let the run continue without the tools of this source.
      // Throw here (or throw `error` again) to fail the whole run instead.
      console.warn('MCP discovery failed for a source, skipping.', error)
    },
  },
})
```

> [!NOTE]
> A source that `onDiscoveryError` gets can be connected already. With `connection: 'close'`, `chat()` still closes it when the run ends, even though it skipped its tools.

### Tool name collisions

If two sources in `mcp.clients` have a tool with the same name, the run fails with `MCPDuplicateToolNameError` (exported from `@tanstack/ai`).

`chat()` is lazy. Discovery starts when something first reads the stream. So the error comes through the stream (the SSE response fails). You cannot catch it with a `try/catch` around the `chat()` call.

Prevent the collision instead. Give one of the clients a `prefix`, or use `createMCPClients`, which adds the config key as a prefix:

```ts
import { chat } from '@tanstack/ai'
import { openaiText } from '@tanstack/ai-openai'
import { createMCPClient } from '@tanstack/ai-mcp'

const messages = [{ role: 'user' as const, content: 'Hello' }]

// Both servers have a tool called "search". Without prefixes, the run
// fails with MCPDuplicateToolNameError. The prefix option prevents this.
const serverA = await createMCPClient({
  transport: { type: 'http', url: process.env.SERVER_A_URL! },
  prefix: 'alpha', // tools become "alpha_search", and so on
})

const serverB = await createMCPClient({
  transport: { type: 'http', url: process.env.SERVER_B_URL! },
  prefix: 'beta', // tools become "beta_search", and so on
})

const stream = chat({
  adapter: openaiText('gpt-6.1-sol'),
  messages,
  threadId: 'thread-1',
  mcp: {
    clients: [serverA, serverB],
    connection: 'close',
  },
})
```

For collisions in `pool.tools()` and the `prefix` options, see [Tool Name Collisions](./mcp-advanced#tool-name-collisions) and [Disable or override the prefix](./mcp-advanced#disable-or-override-the-prefix).
