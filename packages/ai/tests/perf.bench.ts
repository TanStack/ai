import { test, describe } from 'vitest'
import { z } from 'zod'
import { chat } from '../src/activities/chat/index'
import { StreamProcessor } from '../src/activities/chat/stream/processor'
import { toolDefinition } from '../src/activities/chat/tools/tool-definition'
import { memoryStream } from '../src/stream-durability'
import {
  toServerSentEventsResponse,
  toServerSentEventsStream,
} from '../src/stream-to-response'
import { EventType } from '../src/types'
import { createMockAdapter } from './test-utils'
import type { StreamDurability } from '../src/stream-durability'
import type { ModelMessage, StreamChunk, Tool } from '../src/types'

function makeZodTools(count: number): Array<Tool> {
  return Array.from({ length: count }, (_, i) =>
    toolDefinition({
      name: `tool_${i}`,
      description: `Benchmark tool number ${i} for performance testing`,
      inputSchema: z.object({
        query: z.string(),
        limit: z.number().optional(),
        filters: z
          .object({
            category: z.string(),
            active: z.boolean(),
          })
          .optional(),
      }),
      outputSchema: z.object({
        ok: z.boolean(),
        items: z.array(z.string()),
      }),
    }).server(async (input) => ({ ok: true, items: [input.query] })),
  )
}

function makeToolHeavyMessages(): Array<ModelMessage> {
  const messages: Array<ModelMessage> = [
    { role: 'user', content: 'Run multi-step diagnostics across all modules.' },
  ]
  const largePayload = JSON.stringify({
    status: 'ok',
    records: Array.from({ length: 20 }, (_, i) => ({
      id: `rec-${i}`,
      name: `Record ${i}`,
      tags: ['alpha', 'beta', 'gamma'],
      metrics: { latency: i * 1.5, count: i * 10 },
    })),
  })
  const largeArgs = JSON.stringify({
    query: 'diagnostics-filter-with-details',
    limit: 50,
    filters: { category: 'infra-telemetry', active: true },
  })

  for (let i = 0; i < 20; i++) {
    const callId = `call-${i}`
    messages.push({
      role: 'assistant',
      content: `Running step ${i}`,
      toolCalls: [
        {
          id: callId,
          type: 'function',
          function: { name: `tool_${i % 10}`, arguments: largeArgs },
        },
      ],
    })
    messages.push({
      role: 'tool',
      toolCallId: callId,
      content: largePayload,
    })
  }
  while (messages.length < 50) {
    messages.push({
      role: messages.length % 2 === 0 ? 'user' : 'assistant',
      content: `Follow up turn ${messages.length} confirming prior results.`,
    })
  }
  return messages
}

function makeInitialUIMessages(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    id: `hist-${i}`,
    role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
    parts: [
      {
        type: 'text' as const,
        content: `Historical message ${i}: ${'payload '.repeat(8)}`,
      },
    ],
    createdAt: new Date(1_700_000_000_000 + i * 1000),
  }))
}

async function drainFirstSSEChunk(response: Response): Promise<void> {
  const reader = response.body!.getReader()
  try {
    await reader.read()
  } finally {
    await reader.cancel()
    reader.releaseLock()
  }
}

async function drainReadableStream(
  stream: ReadableStream<Uint8Array>,
): Promise<number> {
  const reader = stream.getReader()
  let bytes = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
    }
  } finally {
    reader.releaseLock()
  }
  return bytes
}

const smallMessages: Array<ModelMessage> = [
  { role: 'user', content: 'Hello!' },
  { role: 'assistant', content: 'Hi! How can I help?' },
  { role: 'user', content: 'Tell me a joke.' },
]

const heavyMessages = makeToolHeavyMessages()
const thirtyTools = makeZodTools(30)

const firstTokenChunks: Array<StreamChunk> = [
  { type: EventType.RUN_STARTED, threadId: 't-1', runId: 'r-1', timestamp: 1 },
  {
    type: EventType.TEXT_MESSAGE_START,
    messageId: 'm-1',
    role: 'assistant',
    timestamp: 2,
  },
  {
    type: EventType.TEXT_MESSAGE_CONTENT,
    messageId: 'm-1',
    delta: 'Hi',
    timestamp: 3,
  },
  { type: EventType.TEXT_MESSAGE_END, messageId: 'm-1', timestamp: 4 },
  {
    type: EventType.RUN_FINISHED,
    threadId: 't-1',
    runId: 'r-1',
    timestamp: 5,
    metadata: { tanstack: { finishReason: 'stop' } },
  },
]

function makeThroughputChunks(): Array<StreamChunk> {
  const chunks: Array<StreamChunk> = [
    {
      type: EventType.RUN_STARTED,
      threadId: 't-tp',
      runId: 'r-tp',
      timestamp: 1,
    },
    {
      type: EventType.TEXT_MESSAGE_START,
      messageId: 'm-tp',
      role: 'assistant',
      timestamp: 2,
    },
  ]
  for (let i = 0; i < 2000; i++) {
    chunks.push({
      type: EventType.REASONING_MESSAGE_CONTENT,
      messageId: 'm-tp',
      delta: 'thought ',
      timestamp: 10 + i,
      model: 'test-model',
    } as StreamChunk)
  }
  for (let i = 0; i < 5000; i++) {
    chunks.push({
      type: EventType.TEXT_MESSAGE_CONTENT,
      messageId: 'm-tp',
      delta: 'token ',
      timestamp: 3000 + i,
    })
  }
  chunks.push({
    type: EventType.TOOL_CALL_START,
    toolCallId: 'tc-tp',
    toolCallName: 'tool_0',
    timestamp: 9000,
  })
  const bigJson = JSON.stringify({
    query: 'x'.repeat(10000),
    items: Array.from({ length: 500 }, (_, i) => `item-${i}-${'a'.repeat(70)}`),
  })
  for (let offset = 0; offset < bigJson.length; offset += 10) {
    chunks.push({
      type: EventType.TOOL_CALL_ARGS,
      toolCallId: 'tc-tp',
      delta: bigJson.slice(offset, offset + 10),
      timestamp: 10000 + offset,
    })
  }
  chunks.push({
    type: EventType.TOOL_CALL_END,
    toolCallId: 'tc-tp',
    timestamp: 99000,
  })
  chunks.push({
    type: EventType.TEXT_MESSAGE_END,
    messageId: 'm-tp',
    timestamp: 99001,
  })
  chunks.push({
    type: EventType.RUN_FINISHED,
    threadId: 't-tp',
    runId: 'r-tp',
    timestamp: 99002,
    metadata: { tanstack: { finishReason: 'stop' } },
  })
  return chunks
}

const serverThroughputChunks = makeThroughputChunks()
const initial200Messages = makeInitialUIMessages(200)

const spTextChunks: Array<StreamChunk> = [
  {
    type: EventType.RUN_STARTED,
    threadId: 't-sp',
    runId: 'r-sp',
    timestamp: 1,
  },
  {
    type: EventType.TEXT_MESSAGE_START,
    messageId: 'm-sp',
    role: 'assistant',
    timestamp: 2,
  },
  ...Array.from(
    { length: 2000 },
    (_, i): StreamChunk => ({
      type: EventType.TEXT_MESSAGE_CONTENT,
      messageId: 'm-sp',
      delta: 'word ',
      timestamp: 10 + i,
    }),
  ),
  { type: EventType.TEXT_MESSAGE_END, messageId: 'm-sp', timestamp: 3000 },
  {
    type: EventType.RUN_FINISHED,
    threadId: 't-sp',
    runId: 'r-sp',
    timestamp: 3001,
  },
]

const spReasoningChunks: Array<StreamChunk> = [
  {
    type: EventType.RUN_STARTED,
    threadId: 't-sp',
    runId: 'r-sp',
    timestamp: 1,
  },
  {
    type: EventType.TEXT_MESSAGE_START,
    messageId: 'm-sp',
    role: 'assistant',
    timestamp: 2,
  },
  ...Array.from(
    { length: 2000 },
    (_, i): StreamChunk => ({
      type: EventType.REASONING_MESSAGE_CONTENT,
      messageId: 'm-sp',
      delta: 'step ',
      timestamp: 10 + i,
      metadata: { tanstack: { model: 'test-model' } },
    }),
  ),
  { type: EventType.TEXT_MESSAGE_END, messageId: 'm-sp', timestamp: 3000 },
  {
    type: EventType.RUN_FINISHED,
    threadId: 't-sp',
    runId: 'r-sp',
    timestamp: 3001,
  },
]

const spToolArgsChunks: Array<StreamChunk> = (() => {
  const payload = JSON.stringify({
    items: Array.from({ length: 1250 }, (_, i) => ({
      id: i,
      text: 'val-' + i + '-' + 'x'.repeat(18),
    })),
  })
  const step = Math.max(1, Math.floor(payload.length / 5000))
  const list: Array<StreamChunk> = [
    {
      type: EventType.RUN_STARTED,
      threadId: 't-sp',
      runId: 'r-sp',
      timestamp: 1,
    },
    {
      type: EventType.TEXT_MESSAGE_START,
      messageId: 'm-sp',
      role: 'assistant',
      timestamp: 2,
    },
    {
      type: EventType.TOOL_CALL_START,
      toolCallId: 'tc-sp',
      toolCallName: 'bench',
      timestamp: 3,
    },
  ]
  for (let i = 0; i < payload.length; i += step) {
    list.push({
      type: EventType.TOOL_CALL_ARGS,
      toolCallId: 'tc-sp',
      delta: payload.slice(i, i + step),
      timestamp: 10 + i,
    })
  }
  list.push({
    type: EventType.TOOL_CALL_END,
    toolCallId: 'tc-sp',
    timestamp: 9000,
  })
  list.push({
    type: EventType.RUN_FINISHED,
    threadId: 't-sp',
    runId: 'r-sp',
    timestamp: 9001,
  })
  return list
})()

const spStructuredChunks: Array<StreamChunk> = (() => {
  const obj = {
    summary: 'Structured output benchmark payload',
    entries: Array.from({ length: 400 }, (_, i) => ({
      index: i,
      label: `entry-${i}`,
      detail: 'structured-delta-value',
    })),
  }
  const raw = JSON.stringify(obj)
  const step = Math.max(1, Math.floor(raw.length / 2000))
  const list: Array<StreamChunk> = [
    {
      type: EventType.RUN_STARTED,
      threadId: 't-sp',
      runId: 'r-sp',
      timestamp: 1,
    },
    {
      type: EventType.TEXT_MESSAGE_START,
      messageId: 'm-sp',
      role: 'assistant',
      timestamp: 2,
    },
    {
      type: EventType.CUSTOM,
      name: 'structured-output.start',
      value: { messageId: 'm-sp' },
      timestamp: 3,
    },
  ]
  for (let i = 0; i < raw.length; i += step) {
    list.push({
      type: EventType.TEXT_MESSAGE_CONTENT,
      messageId: 'm-sp',
      delta: raw.slice(i, i + step),
      timestamp: 10 + i,
    })
  }
  list.push({
    type: EventType.CUSTOM,
    name: 'structured-output.complete',
    value: { messageId: 'm-sp', object: obj, raw },
    timestamp: 9000,
  })
  list.push({
    type: EventType.TEXT_MESSAGE_END,
    messageId: 'm-sp',
    timestamp: 9001,
  })
  list.push({
    type: EventType.RUN_FINISHED,
    threadId: 't-sp',
    runId: 'r-sp',
    timestamp: 9002,
  })
  return list
})()

const spNestedSubagentChunks: Array<StreamChunk> = [
  {
    type: EventType.RUN_STARTED,
    threadId: 't-sp',
    runId: 'r-sp',
    timestamp: 1,
  },
  {
    type: EventType.TEXT_MESSAGE_START,
    messageId: 'm-sp',
    role: 'assistant',
    timestamp: 2,
  },
  {
    type: EventType.SUBAGENT_STARTED,
    subagentRunId: 'sub-1',
    name: 'parent-agent',
    timestamp: 3,
  } as StreamChunk,
  {
    type: EventType.SUBAGENT_STARTED,
    subagentRunId: 'sub-2',
    parentSubagentRunId: 'sub-1',
    name: 'child-agent',
    timestamp: 4,
  } as StreamChunk,
  ...Array.from(
    { length: 2000 },
    (_, i) =>
      ({
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId: 'sub-msg',
        delta: 'sub ',
        subagentRunId: 'sub-2',
        timestamp: 10 + i,
      }) as StreamChunk,
  ),
  {
    type: EventType.SUBAGENT_FINISHED,
    subagentRunId: 'sub-2',
    timestamp: 3000,
  } as StreamChunk,
  {
    type: EventType.SUBAGENT_FINISHED,
    subagentRunId: 'sub-1',
    timestamp: 3001,
  } as StreamChunk,
  { type: EventType.TEXT_MESSAGE_END, messageId: 'm-sp', timestamp: 3002 },
  {
    type: EventType.RUN_FINISHED,
    threadId: 't-sp',
    runId: 'r-sp',
    timestamp: 3003,
  },
]

function delayedDurability(runId: string, delayMs: number): StreamDurability {
  const base = memoryStream({ runId })
  return {
    resumeFrom: () => base.resumeFrom(),
    async append(chunks) {
      await new Promise((r) => setTimeout(r, delayMs))
      return base.append(chunks)
    },
    read: (offset, signal) => base.read(offset, signal),
    close: () => base.close(),
    snapshot: () => base.snapshot(),
  }
}

describe('Phase 0.1: Server TTFB', () => {
  test('small chat (2 msgs, 0 tools) -> first SSE byte', async ({
    bench,
    task,
  }) => {
    await bench(task.name, async () => {
      const { adapter } = createMockAdapter({ iterations: [firstTokenChunks] })
      const stream = chat({
        adapter,
        threadId: 'bench-thread',
        messages: smallMessages,
      })
      const res = toServerSentEventsResponse(stream)
      await drainFirstSSEChunk(res)
    }).run({ time: 300, warmupTime: 50, iterations: 5 })
  })

  test('tool-heavy chat (50 msgs, 20 tool calls/results, 30 Zod tools) -> first SSE byte', async ({
    bench,
    task,
  }) => {
    await bench(task.name, async () => {
      const { adapter } = createMockAdapter({ iterations: [firstTokenChunks] })
      const stream = chat({
        adapter,
        threadId: 'bench-thread',
        messages: heavyMessages,
        tools: thirtyTools,
      })
      const res = toServerSentEventsResponse(stream)
      await drainFirstSSEChunk(res)
    }).run({ time: 300, warmupTime: 50, iterations: 5 })
  })

  test('durable stream (memoryStream + 10ms storage RTT) -> first SSE byte', async ({
    bench,
    task,
  }) => {
    await bench(task.name, async () => {
      const { adapter } = createMockAdapter({
        chatStreamFn: () =>
          (async function* () {
            await new Promise((r) => setTimeout(r, 10))
            for (const c of firstTokenChunks) yield c
          })(),
      })
      const runId = `dur-${Math.random().toString(36).slice(2)}`
      const stream = chat({
        adapter,
        threadId: 'bench-thread',
        messages: smallMessages,
        runId,
      })
      const res = toServerSentEventsResponse(stream, {
        durability: { adapter: delayedDurability(runId, 10) },
      })
      const reader = res.body!.getReader()
      const decoder = new TextDecoder()
      try {
        // Read RUN_ACCEPTED then continue until first visible token chunk
        while (true) {
          const { value, done } = await reader.read()
          if (done) break
          if (value && decoder.decode(value).includes('TEXT_MESSAGE_CONTENT')) {
            break
          }
        }
      } finally {
        await reader.cancel()
        reader.releaseLock()
      }
    }).run({ time: 300, warmupTime: 50, iterations: 3 })
  })
})

describe('Phase 0.2: Server streaming throughput', () => {
  test('chat() -> toServerSentEventsStream() (5k text + 2k reasoning + 50KB tool args)', async ({
    bench,
    task,
  }) => {
    await bench(task.name, async () => {
      const { adapter } = createMockAdapter({
        iterations: [serverThroughputChunks],
      })
      const sse = toServerSentEventsStream(
        chat({
          adapter,
          threadId: 'bench-thread',
          messages: smallMessages,
        }),
      )
      await drainReadableStream(sse)
    }).run({ time: 300, warmupTime: 50, iterations: 3 })
  })
})

describe('Phase 0.3: StreamProcessor throughput (200-message history)', () => {
  test('2,000 TEXT_MESSAGE_CONTENT deltas', async ({ bench, task }) => {
    await bench(task.name, () => {
      const sp = new StreamProcessor({ initialMessages: initial200Messages })
      for (const c of spTextChunks) sp.processChunk(c)
    }).run({ time: 300, warmupTime: 50 })
  })

  test('2,000 REASONING_MESSAGE_CONTENT deltas', async ({ bench, task }) => {
    await bench(task.name, () => {
      const sp = new StreamProcessor({ initialMessages: initial200Messages })
      for (const c of spReasoningChunks) sp.processChunk(c)
    }).run({ time: 300, warmupTime: 50 })
  })

  test('5,000 TOOL_CALL_ARGS deltas (50 KB)', async ({ bench, task }) => {
    await bench(task.name, () => {
      const sp = new StreamProcessor({ initialMessages: initial200Messages })
      for (const c of spToolArgsChunks) sp.processChunk(c)
    }).run({ time: 300, warmupTime: 50, iterations: 2 })
  })

  test('2,000 structured-output deltas (20 KB JSON)', async ({
    bench,
    task,
  }) => {
    await bench(task.name, () => {
      const sp = new StreamProcessor({ initialMessages: initial200Messages })
      for (const c of spStructuredChunks) sp.processChunk(c)
    }).run({ time: 300, warmupTime: 50, iterations: 3 })
  })

  test('2,000 nested subagent deltas', async ({ bench, task }) => {
    await bench(task.name, () => {
      const sp = new StreamProcessor({ initialMessages: initial200Messages })
      for (const c of spNestedSubagentChunks) sp.processChunk(c)
    }).run({ time: 300, warmupTime: 50 })
  })
})
