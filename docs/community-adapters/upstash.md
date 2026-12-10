---
title: Upstash
id: upstash-adapter
order: 3
description: "Keep TanStack AI persistence, resumable streams, locks, memory, sandbox snapshots, MCP stores, and stored credentials in Upstash Redis, so they work across serverless instances, reloads, and devices."
keywords:
  - tanstack ai
  - upstash
  - redis
  - persistence
  - resumable streams
  - locks
  - memory
  - sandbox
  - mcp
  - byok
  - serverless
  - community adapter
---

`@upstash/agentkit-tanstack-ai` stores chat state in Upstash Redis. Every serverless instance then reads the same messages, streams, locks, sandboxes, and MCP sessions. Upstash maintains it.

| TanStack AI part | Upstash adapter |
| --- | --- |
| `withPersistence()` / `withGenerationPersistence()` stores | `upstashPersistence()` |
| `StreamDurability` for resumable streams | `upstashStream()` |
| `LockStore` for `withLocks()` | `upstashLocks()` |
| `MemoryAdapter` for `memoryMiddleware()` | `upstashMemory()` |
| `SandboxCheckpointStore` / `SandboxInstanceStore` for `createSandboxSnapshots()` and `withSandbox()` | `upstashSandboxCheckpointStore()`, `upstashSandboxInstanceStore()` |
| `TaskStore` for `createMCPServer()` | `upstashMcpTaskStore()` |
| `MCPEventStore` for MCP Events | `upstashMcpEventStore()` |
| `McpSessionStore` for `createMcpAppCallHandler()` | `upstashMcpSessionStore()` |
| `CredentialStore` for stored provider keys | `upstashCredentials()` |

The client is `@upstash/redis`. It talks HTTP, so it works on edge and serverless runtimes with no connection pool.

## 1. Install

<!-- ::start:tabs variant="package-manager" mode="install" -->

react: @upstash/agentkit-tanstack-ai @tanstack/ai
vue: @upstash/agentkit-tanstack-ai @tanstack/ai
solid: @upstash/agentkit-tanstack-ai @tanstack/ai
svelte: @upstash/agentkit-tanstack-ai @tanstack/ai
preact: @upstash/agentkit-tanstack-ai @tanstack/ai
angular: @upstash/agentkit-tanstack-ai @tanstack/ai
vanilla: @upstash/agentkit-tanstack-ai @tanstack/ai
octane: @upstash/agentkit-tanstack-ai @tanstack/ai

<!-- ::end:tabs -->

Persistence, memory, sandbox, and MCP have their own entry points. Also install the TanStack package for each one that you use:

- `@tanstack/ai-persistence` for `/persistence`.
- `@tanstack/ai-memory` for `/memory`.
- `@tanstack/ai-sandbox` for `/sandbox`.
- `@tanstack/ai-mcp` for `/mcp`.

`/byok` needs only `@tanstack/ai`.

## 2. Set the Redis credentials

Put the credentials of your Upstash Redis database in the environment of your server:

```bash
UPSTASH_REDIS_REST_URL=https://your-db.upstash.io
UPSTASH_REDIS_REST_TOKEN=your-token
```

Every factory reads these two variables. You can also pass your own `redis` client.

## 3. Keep chat history in Redis

`upstashPersistence()` gives you the stores. Pass it to `withPersistence`, the same as any persistence adapter:

```ts
import { chat } from '@tanstack/ai'
import { openaiText } from '@tanstack/ai-openai'
import { withPersistence } from '@tanstack/ai-persistence'
import { upstashPersistence } from '@upstash/agentkit-tanstack-ai/persistence'

const persistence = upstashPersistence()

export const stream = chat({
  adapter: openaiText('gpt-5.5'),
  messages: [{ role: 'user', content: 'hi' }],
  threadId: 'support-chat',
  middleware: [withPersistence(persistence)],
})
```

The chat history of `support-chat` is now in Redis, so every instance can load it. `reconstructChat(persistence, request, ...)` works with no change, so the `GET` handler from the [Persistence Overview](../persistence/overview) needs no other edits.

`upstashPersistence()` gives these stores:

- `messages`, `activities`, `runs`, `interrupts`, and `metadata`.
- `generationRuns`, for `withGenerationPersistence()`.
- `sessions` (a `SessionIndexStore`) and `log` (a `LogStore`).
- `artifacts` and `blobs`, when you pass a bucket. See [Keep generated files](#keep-generated-files).

## Keep generated files

To keep generated files, pass an [Upstash Blob](https://upstash.com/docs/blob) bucket. It adds the `artifacts` and `blobs` stores, which TanStack AI needs together:

```ts
import { Bucket } from '@upstash/blob'
import { upstashPersistence } from '@upstash/agentkit-tanstack-ai/persistence'

const persistence = upstashPersistence({ bucket: Bucket.fromEnv() })
```

- The bytes go to the bucket. The records go to Redis.
- Ranged reads use HTTP `Range` requests.

## Resumable streams

`upstashStream(request)` is a `StreamDurability` adapter. A client that reconnects gets the chunks it missed, then follows the live run, on any instance:

```ts
import {
  chat,
  chatParamsFromRequest,
  resumeServerSentEventsResponse,
  toServerSentEventsResponse,
} from '@tanstack/ai'
import { openaiText } from '@tanstack/ai-openai'
import { upstashStream } from '@upstash/agentkit-tanstack-ai'

export async function POST(request: Request) {
  const params = await chatParamsFromRequest(request)
  const stream = chat({
    adapter: openaiText('gpt-5.5'),
    messages: params.messages,
    threadId: params.threadId,
    runId: params.runId,
  })
  return toServerSentEventsResponse(stream, {
    durability: { adapter: upstashStream(request) },
  })
}

export function GET(request: Request) {
  return resumeServerSentEventsResponse({ adapter: upstashStream(request) })
}
```

- The adapter adds each chunk to a Redis Stream before it delivers the chunk.
- A client reconnects with `Last-Event-ID` or `?offset=`.
- Outside a request handler, use `upstashStream({ runId, offset })`.

See [Resumable Streams](../resumable-streams/overview).

## Locks

`upstashLocks()` is a distributed `LockStore`. Give it to `withLocks` in place of `InMemoryLockStore`. Then `withSandbox` (or your own middleware, through `getLocks`) takes the lock across instances:

```ts
import { chat } from '@tanstack/ai'
import { withLocks } from '@tanstack/ai/locks'
import { openaiText } from '@tanstack/ai-openai'
import { upstashLocks } from '@upstash/agentkit-tanstack-ai'

export const stream = chat({
  adapter: openaiText('gpt-5.5'),
  messages: [{ role: 'user', content: 'hi' }],
  threadId: 'thread-1',
  middleware: [withLocks(upstashLocks())],
})
```

- Each lock is a lease. The default `leaseMs` is 30 seconds. The adapter renews the lease while `fn` runs.
- If a renewal fails, the `signal` passed to `fn` aborts, as the [lock contract](../advanced/locks#distributed-locks-and-leases) requires.
- Release and renewal check the owner in Lua. So an expired owner cannot release a lock that another owner holds now.

## Memory

`upstashMemory()` is a `MemoryAdapter` on Upstash Redis Search. Recall is one hybrid (keyword and semantic) query in Redis, so it does not scan every record on each turn:

```ts
import { chat } from '@tanstack/ai'
import { memoryMiddleware } from '@tanstack/ai-memory'
import { openaiText } from '@tanstack/ai-openai'
import { upstashMemory } from '@upstash/agentkit-tanstack-ai/memory'

declare const session: { userId: string }

export const stream = chat({
  adapter: openaiText('gpt-5.5'),
  messages: [{ role: 'user', content: 'hi' }],
  threadId: 'support-chat',
  middleware: [
    memoryMiddleware({
      adapter: upstashMemory(),
      // Derive the user from your session, never from the request body.
      scope: (ctx) => ({ threadId: ctx.threadId, userId: session.userId }),
    }),
  ],
})
```

- By default, memory is per user, across threads.
- When the scope has no `userId`, memory is per thread. To always keep it per conversation, set `scopeBy: 'thread'`.
- `tenantId` and `namespace` always partition the memory.

See [Memory](../memory/overview).

## Sandbox snapshots

`upstashSandboxCheckpointStore()` and `upstashSandboxInstanceStore()` keep [portable snapshots](../sandbox/portable-snapshots) and sandbox records in Redis. Any server can then resume or fork a thread's sandbox:

```ts
import { chat } from '@tanstack/ai'
import { openaiText } from '@tanstack/ai-openai'
import { withPersistence } from '@tanstack/ai-persistence'
import { createSandboxSnapshots, withSandbox } from '@tanstack/ai-sandbox'
import type { SandboxDefinition } from '@tanstack/ai-sandbox'
import { Bucket } from '@upstash/blob'
import { upstashLocks } from '@upstash/agentkit-tanstack-ai'
import { upstashPersistence } from '@upstash/agentkit-tanstack-ai/persistence'
import {
  upstashSandboxCheckpointStore,
  upstashSandboxInstanceStore,
} from '@upstash/agentkit-tanstack-ai/sandbox'

declare const sandbox: SandboxDefinition

const persistence = upstashPersistence({ bucket: Bucket.fromEnv() })
const instances = upstashSandboxInstanceStore()
const snapshots = createSandboxSnapshots({
  persistence,
  checkpoints: upstashSandboxCheckpointStore(),
  instances,
  locks: upstashLocks(),
})

export const stream = chat({
  adapter: openaiText('gpt-5.5'),
  messages: [{ role: 'user', content: 'hi' }],
  threadId: 'thread-1',
  middleware: [
    withPersistence(snapshots.persistence),
    withSandbox(sandbox, { instances, snapshots }),
  ],
})
```

- The file bytes go to the bucket. Checkpoints, heads, and sandbox records go to Redis.
- Use the same `redis` and `prefix` for the checkpoint store and `upstashPersistence()`. A fork copies the checkpoint and writes the new thread's transcript in one script.
- Checkpoint writes check the writer's lease, so a writer that lost it changes nothing.
- For the sandbox itself, see the [Upstash Box provider](../sandbox/providers).

## MCP stores

`/mcp` has three stores, so MCP state works across instances and restarts:

```ts
import { createMCPClient } from '@tanstack/ai-mcp'
import { createMcpAppCallHandler } from '@tanstack/ai-mcp/apps'
import { createMCPServer } from '@tanstack/ai-mcp/server'
import {
  upstashMcpEventStore,
  upstashMcpSessionStore,
  upstashMcpTaskStore,
} from '@upstash/agentkit-tanstack-ai/mcp'

// Server: tasks/get and tasks/result work on any instance.
export const server = createMCPServer({
  name: 'tools',
  version: '1.0.0',
  tools: [],
  taskStore: upstashMcpTaskStore(),
})

// Client: MCP Events subscriptions that every instance shares.
export const mcp = await createMCPClient({
  transport: { type: 'http', url: 'https://mcp.example.com/mcp' },
  experimental_events: { store: upstashMcpEventStore() },
})

// MCP Apps: widget calls reconnect on any instance.
export const handleCall = createMcpAppCallHandler({
  clients: mcp,
  store: upstashMcpSessionStore({ encryptionKey: process.env.MCP_SESSION_KEY }),
})
```

- `upstashMcpTaskStore()` keeps task records. Cancelling a task still stops it only on the instance that runs it, because TanStack AI keeps the abort controller in memory.
- `upstashMcpEventStore()` keeps subscriptions and cursors. `update` is a compare-and-set.
- `upstashMcpSessionStore()` stores the JSON part of each server descriptor. A function such as `needsApproval` or an `authProvider` cannot be stored, so `resolve` gives it back on `get`. If `resolve` does not return a field that was dropped, `get` returns `null`, so a widget never skips an approval gate.

See [MCP Server Tasks](../mcp/server-tasks), [MCP Events](../tools/mcp-events), and [MCP Apps](../mcp/apps).

## Stored credentials

`upstashCredentials()` is a `CredentialStore` for the provider keys and OAuth tokens that users or organizations save:

```ts
import { storedProviderKeys } from '@tanstack/ai/byok/server'
import { upstashCredentials } from '@upstash/agentkit-tanstack-ai/byok'

declare const session: { tenantId: string; userId: string }

const credentials = upstashCredentials({
  encryptionKey: process.env.CREDENTIALS_KEY,
})

export const keys = storedProviderKeys(credentials, {
  tenantId: session.tenantId,
  userId: session.userId,
})
```

- Set `encryptionKey` (32 bytes) to encrypt secrets with AES-256-GCM. Without it, they are stored as plain JSON.
- `list` returns ids and types only, never a secret.
- `setIf` is a compare-and-set, so two instances that refresh one OAuth token do not overwrite each other.

See [Server Keys](../advanced/server-keys).

## Also in the package

- `toolCache()`: chat middleware that answers repeated tool calls from Redis.
- `rateLimit()`: chat middleware that limits the runs per user before the model call.
- `createSearchTools()`: `search`, `aggregate`, and `count` tools over your own documents.

## Options

### `upstashPersistence()`

| Option | Default | What it does |
| --- | --- | --- |
| `redis` | `Redis.fromEnv()` | Your `@upstash/redis` client. |
| `prefix` | `'agentkit:tanstack'` | The key namespace. |
| `messagesTtlSeconds` | none | Expire idle transcripts. Runs, interrupts, and metadata never expire. |
| `bucket` | none | An Upstash Blob bucket for the `artifacts` and `blobs` stores. |

### `upstashStream()`

| Option | Default | What it does |
| --- | --- | --- |
| `ttlSeconds` | `86400` | How long a run stays resumable after its last chunk. |
| `pollIntervalMs` | `150` | The poll interval for the live tail. The REST API has no blocking reads. |
| `firstChunkDeadlineMs` | `2000` | How long a reader from the start waits for a run that has no output yet. |

### `upstashMemory()`

| Option | Default | What it does |
| --- | --- | --- |
| `scopeBy` | `'user'` | Share memories across the threads of a user, or keep them per `'thread'`. |
| `saveTool` | `true` | Give the model a `save_memory` tool for durable facts. |
| `captureUserMessages` | `true` | Store the user message of each turn. |
| `waitForIndexing` | `true` | Wait for the index on save, so the next turn can recall a memory. |

### Sandbox, MCP, and credential stores

| Option | Applies to | What it does |
| --- | --- | --- |
| `redis`, `prefix` | all | Your client and the key namespace. |
| `ttlSeconds` | instance, task, and MCP session stores | Expire records. Task records expire only after the task finishes. MCP sessions default to 1800 seconds and slide on each read. |
| `encryptionKey` | `upstashCredentials()`, `upstashMcpSessionStore()` | Encrypt stored values at rest. |
| `requireEncryption` | `upstashCredentials()` | Refuse plaintext rows saved before you set a key. |
| `resolve` | `upstashMcpSessionStore()` | Give back the descriptor fields that cannot be stored. |

For every option and feature, see the [AgentKit for TanStack AI docs](https://upstash.com/docs/redis/sdks/agentkit/tanstack-ai). The source and the issues are on [GitHub](https://github.com/upstash/agentkit/tree/main/packages/tanstack-ai).

## Advanced

### How the stores write to Redis

- Records are RedisJSON documents.
- Runs and interrupts are listed through sorted-set indexes: per thread, per run, per parent run, and by detach time for `listReclaimable`.
- Each write updates the document and its indexes in one Lua script. So two instances cannot interleave a write.
- `createOrResume` inserts only if the run does not exist.
- Interrupt `commitBatch` writes all or nothing.

### Contract tests

- `upstashPersistence()` passes `runPersistenceConformance` and `runDurableRunFieldsConformance`.
- `upstashMemory()` passes `runMemoryAdapterContract`.
- The sandbox stores pass `runSandboxCheckpointStoreConformance`, `runSandboxCheckpointForkConformance`, and `runSandboxInstanceStoreConformance`.
