import { test, describe, vi } from 'vitest'
import { EventType, toolDefinition } from '@tanstack/ai/client'
import { z } from 'zod'
import { ChatClient } from '../src/chat-client'
import { fetchServerSentEvents } from '../src/connection-adapters'
import { createChatDevtoolsBridge } from '../src/devtools'
import { localStoragePersistence } from '../src/storage-adapters'
import { selectChatUI } from '../src/ui/selectors'
import type { StreamChunk } from '@tanstack/ai/client'
import type { ChatClientPersistence, UIMessage } from '../src/types'

const { createNoOpChatDevtoolsBridge } = await vi.importActual<
  typeof import('../src/devtools-noop')
>('../src/devtools-noop')

function createMemoryStorage(): Storage {
  const store = new Map<string, string>()
  return {
    get length() {
      return store.size
    },
    clear() {
      store.clear()
    },
    getItem(key) {
      return store.get(key) ?? null
    },
    key(index) {
      return Array.from(store.keys())[index] ?? null
    },
    removeItem(key) {
      store.delete(key)
    },
    setItem(key, value) {
      store.set(key, value)
    },
  }
}

if (typeof globalThis.localStorage === 'undefined') {
  Object.defineProperty(globalThis, 'localStorage', {
    value: createMemoryStorage(),
    configurable: true,
    writable: true,
  })
}

function makeLargeTranscript(targetBytes: number): Array<UIMessage> {
  const messages: Array<UIMessage> = []
  let i = 0
  let total = 0
  while (total < targetBytes) {
    const content = `Message ${i}: ${'benchmark-transcript-content '.repeat(20)}`
    messages.push({
      id: `hist-${i}`,
      role: i % 2 === 0 ? 'user' : 'assistant',
      parts: [{ type: 'text', content }],
      createdAt: new Date(1_700_000_000_000 + i * 1000),
    })
    total += content.length + 120
    i++
  }
  return messages
}

function makeClientZodTools(count: number) {
  return Array.from({ length: count }, (_, i) =>
    toolDefinition({
      name: `client_tool_${i}`,
      description: `Client tool ${i}`,
      inputSchema: z.object({
        id: z.string(),
        options: z.object({ force: z.boolean().optional() }).optional(),
      }),
    }).client(async ({ id }) => ({ ok: true, id })),
  )
}

function makeSseStream(
  chunks: Array<StreamChunk>,
  chunkSize = 0,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  const payload = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('')
  const bytes = encoder.encode(payload)
  if (chunkSize <= 0) {
    return new ReadableStream({
      start(controller) {
        controller.enqueue(bytes)
        controller.close()
      },
    })
  }
  return new ReadableStream({
    start(controller) {
      for (let i = 0; i < bytes.byteLength; i += chunkSize) {
        controller.enqueue(bytes.subarray(i, i + chunkSize))
      }
      controller.close()
    },
  })
}

const hundredKbMessages = makeLargeTranscript(100_000)
const twentyClientTools = makeClientZodTools(20)

const firstTokenSseChunks: Array<StreamChunk> = [
  { type: EventType.RUN_STARTED, threadId: 't-c', runId: 'r-c', timestamp: 1 },
  {
    type: EventType.TEXT_MESSAGE_START,
    messageId: 'm-c',
    role: 'assistant',
    timestamp: 2,
  },
  {
    type: EventType.TEXT_MESSAGE_CONTENT,
    messageId: 'm-c',
    delta: 'Hello',
    timestamp: 3,
  },
  { type: EventType.TEXT_MESSAGE_END, messageId: 'm-c', timestamp: 4 },
  { type: EventType.RUN_FINISHED, threadId: 't-c', runId: 'r-c', timestamp: 5 },
]

const twoThousandTokenChunks: Array<StreamChunk> = [
  {
    type: EventType.RUN_STARTED,
    threadId: 't-c2',
    runId: 'r-c2',
    timestamp: 1,
  },
  {
    type: EventType.TEXT_MESSAGE_START,
    messageId: 'm-c2',
    role: 'assistant',
    timestamp: 2,
  },
  ...Array.from(
    { length: 2000 },
    (_, i): StreamChunk => ({
      type: EventType.TEXT_MESSAGE_CONTENT,
      messageId: 'm-c2',
      delta: 'tok ',
      timestamp: 10 + i,
    }),
  ),
  { type: EventType.TEXT_MESSAGE_END, messageId: 'm-c2', timestamp: 5000 },
  {
    type: EventType.RUN_FINISHED,
    threadId: 't-c2',
    runId: 'r-c2',
    timestamp: 5001,
  },
]

function makeMemoryPersistence(): ChatClientPersistence {
  const map = new Map<string, unknown>()
  return {
    getItem: (id) =>
      (map.get(id) as ReturnType<ChatClientPersistence['getItem']>) ?? null,
    setItem: (id, value) => {
      map.set(id, value)
    },
    removeItem: (id) => {
      map.delete(id)
    },
  }
}

describe('Phase 0.4: Client TTFB & streaming', () => {
  test('sendMessage() -> fetch() dispatch (bare, no-op bridge)', async ({
    bench,
    task,
  }) => {
    await bench(task.name, async () => {
      let resolveFetchDispatched!: () => void
      const dispatched = new Promise<void>((r) => {
        resolveFetchDispatched = r
      })
      const connection = fetchServerSentEvents('/api/chat', {
        fetchClient: async () => {
          resolveFetchDispatched()
          return new Response(makeSseStream(firstTokenSseChunks), {
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
          })
        },
      })
      const client = new ChatClient({
        threadId: 'bench-bare',
        connection,
        devtoolsBridgeFactory: createNoOpChatDevtoolsBridge,
      })
      const sendPromise = client.sendMessage('hi')
      await dispatched
      await sendPromise
      client.dispose()
    }).run({ time: 300, warmupTime: 50 })
  })

  const seededHeavyState = JSON.stringify({
    version: 1,
    messages: hundredKbMessages,
  })

  test('sendMessage() -> fetch() dispatch (100KB localStorage + 20 Zod tools + real devtools)', async ({
    bench,
    task,
  }) => {
    await bench(task.name, async () => {
      globalThis.localStorage?.setItem('bench-ls:bench-heavy', seededHeavyState)
      let resolveFetchDispatched!: () => void
      const dispatched = new Promise<void>((r) => {
        resolveFetchDispatched = r
      })
      const connection = fetchServerSentEvents('/api/chat', {
        fetchClient: async () => {
          resolveFetchDispatched()
          return new Response(makeSseStream(firstTokenSseChunks), {
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
          })
        },
      })
      const persistence = localStoragePersistence({ keyPrefix: 'bench-ls:' })
      const client = new ChatClient({
        threadId: 'bench-heavy',
        connection,
        initialMessages: hundredKbMessages,
        persistence,
        tools: twentyClientTools,
        devtoolsBridgeFactory: createChatDevtoolsBridge,
      })
      const sendPromise = client.sendMessage('hi')
      await dispatched
      await sendPromise
      client.dispose()
    }).run({ time: 300, warmupTime: 50 })
  })

  test('first SSE byte -> onMessagesChange latency (fetchServerSentEvents)', async ({
    bench,
    task,
  }) => {
    await bench(task.name, async () => {
      let resolveUpdated!: () => void
      const updated = new Promise<void>((r) => {
        resolveUpdated = r
      })
      const connection = fetchServerSentEvents('/api/chat', {
        fetchClient: async () =>
          new Response(makeSseStream(firstTokenSseChunks), {
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
          }),
      })
      const client = new ChatClient({
        threadId: 'bench-sse-ttft',
        connection,
        devtoolsBridgeFactory: createNoOpChatDevtoolsBridge,
        onMessagesChange(messages) {
          if (messages.some((m) => m.role === 'assistant')) {
            resolveUpdated()
          }
        },
      })
      const p = client.sendMessage('hi')
      await updated
      await p
      client.dispose()
    }).run({ time: 300, warmupTime: 50 })
  })

  test('2,000-token stream over 100KB transcript (persistence + selectChatUI + no-op bridge)', async ({
    bench,
    task,
  }) => {
    await bench(task.name, async () => {
      const connection = fetchServerSentEvents('/api/chat', {
        fetchClient: async () =>
          new Response(makeSseStream(twoThousandTokenChunks, 256), {
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
          }),
      })
      const client = new ChatClient({
        threadId: 'bench-stream-noop',
        connection,
        initialMessages: hundredKbMessages,
        persistence: makeMemoryPersistence(),
        devtoolsBridgeFactory: createNoOpChatDevtoolsBridge,
        onMessagesChange(messages) {
          selectChatUI({ messages })
        },
      })
      await client.sendMessage('stream')
      client.dispose()
    }).run({ time: 300, warmupTime: 50, iterations: 3 })
  })

  test('2,000-token stream over 100KB transcript (persistence + selectChatUI + real devtools)', async ({
    bench,
    task,
  }) => {
    await bench(task.name, async () => {
      const connection = fetchServerSentEvents('/api/chat', {
        fetchClient: async () =>
          new Response(makeSseStream(twoThousandTokenChunks, 256), {
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
          }),
      })
      const client = new ChatClient({
        threadId: 'bench-stream-devtools',
        connection,
        initialMessages: hundredKbMessages,
        persistence: makeMemoryPersistence(),
        devtoolsBridgeFactory: createChatDevtoolsBridge,
        onMessagesChange(messages) {
          selectChatUI({ messages })
        },
      })
      await client.sendMessage('stream')
      client.dispose()
    }).run({ time: 300, warmupTime: 50, iterations: 3 })
  })
})
