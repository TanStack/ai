import { createFileRoute } from '@tanstack/react-router'
import {
  INTERRUPT_BINDING_METADATA_KEY,
  INTERRUPT_BINDING_VERSION,
  canonicalInterruptJson,
  chat,
  defineChatMiddleware,
  digestInterruptJson,
  memoryStream,
  resumeServerSentEventsResponse,
  toolDefinition,
  toServerSentEventsResponse,
} from '@tanstack/ai'
import {
  memoryPersistence,
  reconstructChat,
  withPersistence,
} from '@tanstack/ai-persistence'
import { z } from 'zod'
import type {
  AnyTextAdapter,
  ModelMessage,
  RunAgentResumeItem,
  StreamChunk,
  TokenUsage,
  Tool,
  UIMessage,
} from '@tanstack/ai'

/**
 * Provider-free harness route for the browser-refresh persistence story. It
 * mirrors the production wiring of `examples/.../api.persistent-chat.ts` — a
 * `memoryStream(request)` delivery sink plus a GET resume handler that makes the
 * connection resumable — but uses fixed AG-UI sequences and a fixed adapter
 * instead of calling an LLM, so the e2e is deterministic with nothing to mock.
 *
 * Five scenarios (`?scenario=`):
 *
 * - `text` (default) — a run that streams one assistant text message and
 *   finishes cleanly (`outcome: success`). The client persists the transcript
 *   to its `localStoragePersistence` combined record; the resume half is
 *   cleared on the successful terminal. A reload restores the messages.
 * - `interrupt` — a run that ends on a single BOUND generic interrupt
 *   (carrying a resume binding, exactly like `api.foreign-interrupt`). The
 *   client folds the pending-interrupt resume snapshot into the SAME combined
 *   record, so a reload rehydrates the interrupt from `localStorage` alone
 *   (no server round-trip).
 * - `server-interrupt` — the SERVER-authoritative counterpart. The client runs
 *   `persistence: true` (caches nothing), so on mount it hydrates from the
 *   GET below, which returns a `reconstructChat`-shaped JSON carrying a pending
 *   interrupt. Proves a fresh client (empty `localStorage`) re-prompts the
 *   approval from the server alone — the path that was previously broken.
 * - `structured-output` — runs separate structured-output finalization through
 *   `withPersistence`, then hydrates the completed structured-output part from
 *   the server through `reconstructChat`.
 * - `harness-output` — emits event-sourced structured output (the harness
 *   adapter path) through `withPersistence`, then hydrates the prose message
 *   and the structured-output message from `reconstructChat`.
 * - `usage` — runs two provider calls through server persistence and returns
 *   their stored cumulative usage.
 * - `tool-error` — runs a server tool that throws through `withPersistence`,
 *   then hydrates the failed tool call from `reconstructChat`.
 * - `subagent-stopped` — reconstructs a stopped child. Its run record has no
 *   error, so the card error comes from the stored child metadata.
 * - `stopped-progress`: stops a run after a middleware emits a
 *   `{ batch: true }` CUSTOM event, then hydrates the stopped assistant
 *   message from `reconstructChat` to check its stored metadata.
 *
 * Exempt from the aimock policy: this route never reaches an LLM provider's HTTP
 * layer, so there is nothing to mock.
 */

const REPLY_TEXT = 'PERSIST_OK the lighthouse still turns.'

const structuredOutputPersistence = memoryPersistence()
const structuredOutputSchema = z.object({ name: z.string() })
const structuredOutputTool = toolDefinition({
  name: 'lookup_programmer',
  description: 'Look up a programmer',
  inputSchema: z.object({}),
}).server(() => ({ found: true }))
const structuredOutputAdapter: AnyTextAdapter = {
  kind: 'text',
  name: 'fixed',
  model: 'test-model',
  '~types': {},
  chatStream: ({ threadId, runId }: { threadId: string; runId: string }) =>
    textRun(threadId, runId),
  structuredOutput: () =>
    Promise.resolve({
      data: { name: 'Ada Lovelace' },
      rawText: '{"name":"Ada Lovelace"}',
    }),
} as unknown as AnyTextAdapter

const harnessOutputPersistence = memoryPersistence()
const HARNESS_PROSE = 'looking around the repo'
const HARNESS_RAW = '{"name":"Ada Lovelace"}'

function harnessOutputRun(
  threadId: string,
  runId: string,
): AsyncIterable<StreamChunk> {
  return (async function* () {
    yield {
      type: 'RUN_STARTED',
      threadId,
      runId,
      timestamp: Date.now(),
    } as StreamChunk
    yield {
      type: 'TEXT_MESSAGE_START',
      messageId: 'harness-prose',
      role: 'assistant',
      timestamp: Date.now(),
    } as StreamChunk
    yield {
      type: 'TEXT_MESSAGE_CONTENT',
      messageId: 'harness-prose',
      delta: HARNESS_PROSE,
      content: HARNESS_PROSE,
      timestamp: Date.now(),
    } as StreamChunk
    yield {
      type: 'TEXT_MESSAGE_END',
      messageId: 'harness-prose',
      timestamp: Date.now(),
    } as StreamChunk
    yield {
      type: 'CUSTOM',
      name: 'structured-output.start',
      value: { messageId: 'harness-so' },
      timestamp: Date.now(),
    } as StreamChunk
    yield {
      type: 'CUSTOM',
      name: 'structured-output.complete',
      value: {
        messageId: 'harness-so',
        object: { name: 'Ada Lovelace' },
        raw: HARNESS_RAW,
      },
      timestamp: Date.now(),
    } as StreamChunk
    yield {
      type: 'RUN_FINISHED',
      threadId,
      runId,
      timestamp: Date.now(),
      outcome: { type: 'success' },
    } as StreamChunk
  })()
}

const harnessOutputAdapter: AnyTextAdapter = {
  kind: 'text',
  name: 'fixed',
  model: 'test-model',
  '~types': {},
  supportsCombinedToolsAndSchema: () => true,
  combinedStructuredOutputSource: () => 'event',
  chatStream: ({ threadId, runId }: { threadId: string; runId: string }) =>
    harnessOutputRun(threadId, runId),
} as unknown as AnyTextAdapter

const toolErrorPersistence = memoryPersistence()
const subagentStoppedPersistence = memoryPersistence()
const failingTool = toolDefinition({
  name: 'check_status',
  description: 'Check the service status',
  inputSchema: z.object({}),
}).server(() => {
  throw new Error('Status service unavailable')
})

function toolErrorRun(
  threadId: string,
  runId: string,
  messages: ReadonlyArray<{ role: string }>,
): AsyncIterable<StreamChunk> {
  if (messages.some((message) => message.role === 'tool')) {
    return textRun(threadId, runId)
  }
  return (async function* () {
    yield {
      type: 'RUN_STARTED',
      threadId,
      runId,
      timestamp: Date.now(),
    } as StreamChunk
    yield {
      type: 'TOOL_CALL_START',
      toolCallId: 'call-status',
      toolCallName: 'check_status',
      timestamp: Date.now(),
    } as StreamChunk
    yield {
      type: 'TOOL_CALL_ARGS',
      toolCallId: 'call-status',
      delta: '{}',
      timestamp: Date.now(),
    } as StreamChunk
    yield {
      type: 'TOOL_CALL_END',
      toolCallId: 'call-status',
      timestamp: Date.now(),
    } as StreamChunk
    yield {
      type: 'RUN_FINISHED',
      threadId,
      runId,
      finishReason: 'tool_calls',
      timestamp: Date.now(),
    } as StreamChunk
  })()
}

const toolErrorAdapter: AnyTextAdapter = {
  kind: 'text',
  name: 'fixed',
  model: 'test-model',
  '~types': {},
  chatStream: ({
    threadId,
    runId,
    messages,
  }: {
    threadId: string
    runId: string
    messages: ReadonlyArray<{ role: string }>
  }) => toolErrorRun(threadId, runId, messages),
} as unknown as AnyTextAdapter

const stoppedProgressPersistence = memoryPersistence()
const stoppedProgressAdapter: AnyTextAdapter = {
  kind: 'text',
  name: 'fixed',
  model: 'test-model',
  '~types': {},
  chatStream: ({ threadId, runId }: { threadId: string; runId: string }) =>
    textRun(threadId, runId),
} as unknown as AnyTextAdapter
const progressMiddleware = defineChatMiddleware({
  name: 'progress',
  onChunk(ctx, chunk) {
    if (chunk.type === 'TEXT_MESSAGE_CONTENT') {
      ctx.emitCustomEvent('progress', { step: 1 }, { batch: true })
    }
    // Stop once withPersistence, listed first, has seen the batched event.
    if (chunk.type === 'CUSTOM' && chunk.name === 'progress') ctx.abort()
  },
})

const confirmSchema = {
  type: 'object',
  properties: { confirmed: { type: 'boolean' } },
  required: ['confirmed'],
}

function textRun(
  threadId: string,
  runId: string,
  usage?: TokenUsage,
): AsyncIterable<StreamChunk> {
  return (async function* () {
    yield {
      type: 'RUN_STARTED',
      threadId,
      runId,
      timestamp: Date.now(),
    } as StreamChunk
    yield {
      type: 'TEXT_MESSAGE_START',
      messageId: 'assistant-1',
      role: 'assistant',
      timestamp: Date.now(),
    } as StreamChunk
    yield {
      type: 'TEXT_MESSAGE_CONTENT',
      messageId: 'assistant-1',
      delta: REPLY_TEXT,
      content: REPLY_TEXT,
      timestamp: Date.now(),
    } as StreamChunk
    yield {
      type: 'TEXT_MESSAGE_END',
      messageId: 'assistant-1',
      timestamp: Date.now(),
    } as StreamChunk
    yield {
      type: 'RUN_FINISHED',
      threadId,
      runId,
      timestamp: Date.now(),
      outcome: { type: 'success' },
      ...(usage ? { usage } : {}),
    } as StreamChunk
  })()
}

const usagePersistence = memoryPersistence()
const usageTool: Tool = {
  name: 'search',
  description: 'Search',
  execute: () => ({ hits: [] }),
}
const usageAdapter = {
  kind: 'text',
  name: 'fixed',
  model: 'test-model',
  '~types': {},
  chatStream: ({ threadId, runId }: { threadId: string; runId: string }) =>
    textRun(threadId, runId, {
      promptTokens: 12,
      completionTokens: 4,
      totalTokens: 16,
    }),
  structuredOutput: () =>
    Promise.resolve({
      data: { name: 'Ada Lovelace' },
      rawText: '{"name":"Ada Lovelace"}',
      usage: {
        promptTokens: 7,
        completionTokens: 2,
        totalTokens: 9,
      },
    }),
} as unknown as AnyTextAdapter

async function cumulativeUsage(threadId: string, runId: string) {
  const stream = chat({
    adapter: usageAdapter,
    messages: [{ role: 'user', content: 'Name the programmer' }],
    tools: [usageTool],
    outputSchema: {
      type: 'object',
      properties: { name: { type: 'string' } },
    },
    stream: true,
    threadId,
    runId,
    middleware: [withPersistence(usagePersistence)],
  })
  for await (const _ of stream) void _
  return usagePersistence.stores.runs?.get(runId)
}

function interruptRun(
  threadId: string,
  runId: string,
): AsyncIterable<StreamChunk> {
  return (async function* () {
    yield {
      type: 'RUN_STARTED',
      threadId,
      runId,
      timestamp: Date.now(),
    } as StreamChunk
    yield {
      type: 'RUN_FINISHED',
      threadId,
      runId,
      timestamp: Date.now(),
      outcome: {
        type: 'interrupt',
        interrupts: [
          {
            id: 'confirm-shipment',
            reason: 'confirmation',
            message: 'Confirm the shipment?',
            responseSchema: confirmSchema,
            metadata: {
              [INTERRUPT_BINDING_METADATA_KEY]: {
                v: INTERRUPT_BINDING_VERSION,
                kind: 'generic',
                interruptId: 'confirm-shipment',
                interruptedRunId: runId,
                generation: 0,
                responseSchemaHash: digestInterruptJson(
                  canonicalInterruptJson(confirmSchema),
                ),
              },
            },
          },
        ],
      },
    } as StreamChunk
  })()
}

const approvalReloadPersistence = memoryPersistence()
const approvalExecCounts = new Map<string, number>()
const deleteOrderTool = toolDefinition({
  name: 'delete_order',
  description: 'Delete an order',
  inputSchema: z.object({ id: z.string() }),
  needsApproval: true,
}).server(({ id }, ctx) => {
  const key = ctx?.threadId ?? 'default'
  const count = (approvalExecCounts.get(key) ?? 0) + 1
  approvalExecCounts.set(key, count)
  return { deleted: id, count }
})

function toolCallChunkRun(
  threadId: string,
  runId: string,
  toolCallId: string,
  toolCallName: string,
  argsJson: string,
): AsyncIterable<StreamChunk> {
  return (async function* () {
    yield {
      type: 'RUN_STARTED',
      threadId,
      runId,
      timestamp: Date.now(),
    } as StreamChunk
    yield {
      type: 'TOOL_CALL_START',
      toolCallId,
      toolCallName,
      timestamp: Date.now(),
    } as StreamChunk
    yield {
      type: 'TOOL_CALL_ARGS',
      toolCallId,
      delta: argsJson,
      timestamp: Date.now(),
    } as StreamChunk
    yield {
      type: 'TOOL_CALL_END',
      toolCallId,
      timestamp: Date.now(),
    } as StreamChunk
    yield {
      type: 'RUN_FINISHED',
      threadId,
      runId,
      finishReason: 'tool_calls',
      timestamp: Date.now(),
    } as StreamChunk
  })()
}

function customTextRun(
  threadId: string,
  runId: string,
  content: string,
  messageId = `assistant-${runId}`,
): AsyncIterable<StreamChunk> {
  return (async function* () {
    yield {
      type: 'RUN_STARTED',
      threadId,
      runId,
      timestamp: Date.now(),
    } as StreamChunk
    yield {
      type: 'TEXT_MESSAGE_START',
      messageId,
      role: 'assistant',
      timestamp: Date.now(),
    } as StreamChunk
    yield {
      type: 'TEXT_MESSAGE_CONTENT',
      messageId,
      delta: content,
      content,
      timestamp: Date.now(),
    } as StreamChunk
    yield {
      type: 'TEXT_MESSAGE_END',
      messageId,
      timestamp: Date.now(),
    } as StreamChunk
    yield {
      type: 'RUN_FINISHED',
      threadId,
      runId,
      timestamp: Date.now(),
      outcome: { type: 'success' },
    } as StreamChunk
  })()
}

const approvalReloadAdapter: AnyTextAdapter = {
  kind: 'text',
  name: 'fixed',
  model: 'test-model',
  '~types': {},
  chatStream: ({
    threadId,
    runId,
    messages,
  }: {
    threadId: string
    runId: string
    messages: ReadonlyArray<{ role: string }>
  }) => {
    if (messages.some((message) => message.role === 'tool')) {
      const count = approvalExecCounts.get(threadId) ?? 0
      return customTextRun(threadId, runId, `DELETED_ONCE count=${count}`)
    }
    return toolCallChunkRun(
      threadId,
      runId,
      `call-delete-${threadId}`,
      'delete_order',
      '{"id":"77"}',
    )
  },
} as unknown as AnyTextAdapter

interface MidContinuationGate {
  started: boolean
  released: boolean
  release: () => void
  gate: Promise<void>
}

const midContinuationPersistence = memoryPersistence()
const midContinuationGates = new Map<string, MidContinuationGate>()

function getMidContinuationGate(threadId: string): MidContinuationGate {
  let entry = midContinuationGates.get(threadId)
  if (!entry) {
    let release = () => {}
    const gate = new Promise<void>((resolve) => {
      release = () => {
        if (entry) entry.released = true
        resolve()
      }
    })
    entry = { started: false, released: false, release, gate }
    midContinuationGates.set(threadId, entry)
  }
  return entry
}

const slowDeleteTool = toolDefinition({
  name: 'slow_delete',
  description: 'Delete an order slowly',
  inputSchema: z.object({ id: z.string() }),
  needsApproval: true,
}).server(async ({ id }, ctx) => {
  const entry = getMidContinuationGate(ctx?.threadId ?? 'default')
  entry.started = true
  await entry.gate
  return { deleted: id }
})

const midContinuationAdapter: AnyTextAdapter = {
  kind: 'text',
  name: 'fixed',
  model: 'test-model',
  '~types': {},
  chatStream: ({
    threadId,
    runId,
    messages,
  }: {
    threadId: string
    runId: string
    messages: ReadonlyArray<{ role: string }>
  }) => {
    if (messages.some((message) => message.role === 'tool')) {
      return customTextRun(threadId, runId, 'MID_CONT_DONE')
    }
    return toolCallChunkRun(
      threadId,
      runId,
      `call-slow-${threadId}`,
      'slow_delete',
      '{"id":"55"}',
    )
  },
} as unknown as AnyTextAdapter

const declineFailPersistence = memoryPersistence()
const declineExecCounts = new Map<string, number>()
const chargeCardTool = toolDefinition({
  name: 'charge_card',
  description: 'Charge a credit card',
  inputSchema: z.object({ amount: z.number() }),
  needsApproval: true,
}).server(({ amount }, ctx) => {
  const key = ctx?.threadId ?? 'default'
  declineExecCounts.set(key, (declineExecCounts.get(key) ?? 0) + 1)
  return { charged: amount }
})

const declineFailAdapter: AnyTextAdapter = {
  kind: 'text',
  name: 'fixed',
  model: 'test-model',
  '~types': {},
  chatStream: ({
    threadId,
    runId,
    messages,
  }: {
    threadId: string
    runId: string
    messages: ReadonlyArray<{ role: string }>
  }) => {
    if (messages.some((message) => message.role === 'tool')) {
      return (async function* () {
        yield {
          type: 'RUN_STARTED',
          threadId,
          runId,
          timestamp: Date.now(),
        } as StreamChunk
        throw new Error('provider 500 after decline')
      })()
    }
    return toolCallChunkRun(
      threadId,
      runId,
      `call-charge-${threadId}`,
      'charge_card',
      '{"amount":99}',
    )
  },
} as unknown as AnyTextAdapter

const clientToolPersistence = memoryPersistence()
const getTimezoneDef = toolDefinition({
  name: 'get_timezone',
  description: 'Get browser timezone',
  inputSchema: z.object({}),
  outputSchema: z.object({ tz: z.string() }),
})

const clientToolAdapter: AnyTextAdapter = {
  kind: 'text',
  name: 'fixed',
  model: 'test-model',
  '~types': {},
  chatStream: ({
    threadId,
    runId,
    messages,
  }: {
    threadId: string
    runId: string
    messages: ReadonlyArray<{ role: string; content?: unknown }>
  }) => {
    const lastUser = [...messages]
      .reverse()
      .find((message) => message.role === 'user')
    if (
      typeof lastUser?.content === 'string' &&
      lastUser.content.includes('ping')
    ) {
      return customTextRun(threadId, runId, 'PONG_OK')
    }
    if (messages.some((message) => message.role === 'tool')) {
      return customTextRun(threadId, runId, 'TZ_RESOLVED UTC')
    }
    return toolCallChunkRun(
      threadId,
      runId,
      `call-tz-${threadId}`,
      'get_timezone',
      '{}',
    )
  },
} as unknown as AnyTextAdapter

const lookupPriceTool = toolDefinition({
  name: 'lookup_price',
  description: 'Look up an item price',
  inputSchema: z.object({ item: z.string() }),
}).server(async ({ item }) => {
  await new Promise((resolve) => setTimeout(resolve, 60))
  return { item, price: 42 }
})

const buyItemTool = toolDefinition({
  name: 'buy_item',
  description: 'Buy an item',
  inputSchema: z.object({ item: z.string(), price: z.number() }),
  needsApproval: true,
}).server(({ item, price }) => ({ bought: item, price }))

const multiIterCutAdapter: AnyTextAdapter = {
  kind: 'text',
  name: 'fixed',
  model: 'test-model',
  '~types': {},
  chatStream: ({
    threadId,
    runId,
    messages,
  }: {
    threadId: string
    runId: string
    messages: ReadonlyArray<{ role: string }>
  }) => {
    const toolCount = messages.filter(
      (message) => message.role === 'tool',
    ).length
    if (toolCount === 0) {
      return toolCallChunkRun(
        threadId,
        runId,
        `call-lookup-${threadId}`,
        'lookup_price',
        '{"item":"guitar"}',
      )
    }
    if (toolCount === 1) {
      return toolCallChunkRun(
        threadId,
        runId,
        `call-buy-${threadId}`,
        'buy_item',
        '{"item":"guitar","price":42}',
      )
    }
    return customTextRun(threadId, runId, 'BOUGHT_GUITAR')
  },
} as unknown as AnyTextAdapter

function messagesField(body: unknown): Array<UIMessage | ModelMessage> {
  if (typeof body !== 'object' || body === null || !('messages' in body)) {
    return []
  }
  const value: unknown = (body as Record<string, unknown>).messages
  return Array.isArray(value) ? (value as Array<UIMessage | ModelMessage>) : []
}

function resumeField(body: unknown): Array<RunAgentResumeItem> | undefined {
  if (typeof body !== 'object' || body === null || !('resume' in body)) {
    return undefined
  }
  const value: unknown = (body as Record<string, unknown>).resume
  return Array.isArray(value) ? (value as Array<RunAgentResumeItem>) : undefined
}

function stringField(body: unknown, key: string): string | undefined {
  if (typeof body !== 'object' || body === null || !(key in body)) {
    return undefined
  }
  const value: unknown = (body as Record<string, unknown>)[key]
  return typeof value === 'string' ? value : undefined
}

function scenarioOf(
  request: Request,
):
  | 'text'
  | 'interrupt'
  | 'server-interrupt'
  | 'structured-output'
  | 'harness-output'
  | 'usage'
  | 'retry-run'
  | 'tool-error'
  | 'subagent-stopped'
  | 'stopped-progress'
  | 'approval-reload'
  | 'approval-mid-continuation'
  | 'decline-llm-fail'
  | 'client-tool-reload'
  | 'multi-iter-cut' {
  try {
    const value = new URL(request.url).searchParams.get('scenario')
    if (value === 'interrupt') return 'interrupt'
    if (value === 'server-interrupt') return 'server-interrupt'
    if (value === 'structured-output') return 'structured-output'
    if (value === 'harness-output') return 'harness-output'
    if (value === 'retry-run') return value
    if (value === 'usage') return 'usage'
    if (value === 'tool-error') return 'tool-error'
    if (value === 'subagent-stopped') return 'subagent-stopped'
    if (value === 'stopped-progress') return 'stopped-progress'
    if (value === 'approval-reload') return 'approval-reload'
    if (value === 'approval-mid-continuation') {
      return 'approval-mid-continuation'
    }
    if (value === 'decline-llm-fail') return 'decline-llm-fail'
    if (value === 'client-tool-reload') return 'client-tool-reload'
    if (value === 'multi-iter-cut') return 'multi-iter-cut'
    return 'text'
  } catch {
    return 'text'
  }
}

// The pending interrupt a server-authoritative client rehydrates from the GET
// below. It is the same BOUND generic interrupt shape the `interrupt` run ends
// on, but delivered as `reconstructChat`'s `interrupts.pending[]` payload rather
// than a live terminal — so the client restores it from the server on mount.
const SERVER_INTERRUPT_RUN_ID = 'server-interrupt-run'

function serverInterruptReconstruction(): {
  messages: []
  activeRun: null
  interrupts: { runId: string; pending: Array<Record<string, unknown>> }
} {
  return {
    messages: [],
    activeRun: null,
    interrupts: {
      runId: SERVER_INTERRUPT_RUN_ID,
      pending: [
        {
          id: 'confirm-shipment',
          reason: 'confirmation',
          message: 'Confirm the shipment?',
          responseSchema: confirmSchema,
          metadata: {
            [INTERRUPT_BINDING_METADATA_KEY]: {
              v: INTERRUPT_BINDING_VERSION,
              kind: 'generic',
              interruptId: 'confirm-shipment',
              interruptedRunId: SERVER_INTERRUPT_RUN_ID,
              generation: 0,
              responseSchemaHash: digestInterruptJson(
                canonicalInterruptJson(confirmSchema),
              ),
            },
          },
        },
      ],
    },
  }
}

export const Route = createFileRoute('/api/persistence-durability')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const body: unknown = await request.json()
        const threadId = stringField(body, 'threadId') ?? 'persistence-thread'
        const runId = stringField(body, 'runId') ?? crypto.randomUUID()
        const scenario = scenarioOf(request)
        if (scenario === 'structured-output') {
          const stream = chat({
            adapter: structuredOutputAdapter,
            messages: [{ role: 'user', content: 'Name the programmer' }],
            tools: [structuredOutputTool],
            outputSchema: structuredOutputSchema,
            stream: true,
            threadId,
            runId,
            middleware: [withPersistence(structuredOutputPersistence)],
          })
          for await (const _ of stream) void _
          return Response.json({ runId, threadId })
        }
        if (scenario === 'harness-output') {
          const stream = chat({
            adapter: harnessOutputAdapter,
            messages: [{ role: 'user', content: 'Name the programmer' }],
            outputSchema: structuredOutputSchema,
            stream: true,
            threadId,
            runId,
            middleware: [withPersistence(harnessOutputPersistence)],
          })
          for await (const _ of stream) void _
          return Response.json({ runId, threadId })
        }
        if (scenario === 'tool-error') {
          const stream = chat({
            adapter: toolErrorAdapter,
            messages: [{ role: 'user', content: 'Is the service up?' }],
            tools: [failingTool],
            threadId,
            runId,
            middleware: [withPersistence(toolErrorPersistence)],
          })
          for await (const _ of stream) void _
          return Response.json({ runId, threadId })
        }
        if (scenario === 'subagent-stopped') {
          const { stores } = subagentStoppedPersistence
          if (!stores.messages || !stores.runs) {
            throw new Error('memory persistence has message and run stores')
          }
          const startedAt = Date.now()
          const childRunId = `${runId}-child`
          await stores.runs.createOrResume({
            runId,
            threadId,
            status: 'completed',
            startedAt,
            finishedAt: startedAt,
          })
          await stores.messages.saveThread(threadId, [
            {
              id: `assistant:${runId}`,
              role: 'assistant',
              content: '',
              metadata: { tanstack: { runId } },
            },
          ])
          await stores.runs.createOrResume({
            runId: childRunId,
            threadId: `subagent:${childRunId}`,
            parentRunId: runId,
            subagentRunId: childRunId,
            name: 'researcher',
            status: 'aborted',
            startedAt,
            finishedAt: startedAt,
          })
          await stores.messages.saveThread(`subagent:${childRunId}`, [
            {
              id: `child:${childRunId}`,
              role: 'assistant',
              content: '',
              metadata: {
                tanstack: {
                  subagent: {
                    name: 'researcher',
                    status: 'error',
                    error: { message: 'Stopped' },
                    placeholder: true,
                  },
                },
              },
            },
          ])
          return Response.json({ runId, threadId })
        }
        if (scenario === 'stopped-progress') {
          const stream = chat({
            adapter: stoppedProgressAdapter,
            messages: [
              { role: 'user', content: 'tell me about the lighthouse' },
            ],
            threadId,
            runId,
            middleware: [
              withPersistence(stoppedProgressPersistence, {
                snapshotStreaming: true,
                snapshotIntervalMs: 0,
              }),
              progressMiddleware,
            ],
          })
          for await (const _ of stream) void _
          return Response.json({ runId, threadId })
        }
        if (scenario === 'retry-run') {
          const { runs } = memoryPersistence().stores
          await runs.createOrResume({ runId, threadId, startedAt: 1 })
          await runs.update(runId, {
            status: 'failed',
            finishedAt: 2,
            error: { message: 'Provider unavailable' },
          })
          await runs.update(runId, { status: 'running' })
          return Response.json(await runs.findActiveRun(threadId))
        }
        if (scenario === 'usage') {
          const run = await cumulativeUsage(threadId, runId)
          return Response.json({ runId, threadId, usage: run?.usage })
        }
        if (scenario === 'approval-reload') {
          const parentRunId = stringField(body, 'parentRunId')
          const resume = resumeField(body)
          const stream = chat({
            adapter: approvalReloadAdapter,
            messages: messagesField(body),
            tools: [deleteOrderTool],
            threadId,
            runId,
            ...(parentRunId ? { parentRunId } : {}),
            ...(resume ? { resume } : {}),
            middleware: [withPersistence(approvalReloadPersistence)],
          })
          return toServerSentEventsResponse(stream, {
            durability: { adapter: memoryStream(request) },
          })
        }
        if (scenario === 'approval-mid-continuation') {
          const parentRunId = stringField(body, 'parentRunId')
          const resume = resumeField(body)
          const stream = chat({
            adapter: midContinuationAdapter,
            messages: messagesField(body),
            tools: [slowDeleteTool],
            threadId,
            runId,
            ...(parentRunId ? { parentRunId } : {}),
            ...(resume ? { resume } : {}),
            middleware: [withPersistence(midContinuationPersistence)],
          })
          return toServerSentEventsResponse(stream, {
            durability: { adapter: memoryStream(request) },
          })
        }
        if (scenario === 'decline-llm-fail') {
          const parentRunId = stringField(body, 'parentRunId')
          const resume = resumeField(body)
          const stream = chat({
            adapter: declineFailAdapter,
            messages: messagesField(body),
            tools: [chargeCardTool],
            threadId,
            runId,
            ...(parentRunId ? { parentRunId } : {}),
            ...(resume ? { resume } : {}),
            middleware: [withPersistence(declineFailPersistence)],
          })
          return toServerSentEventsResponse(stream)
        }
        if (scenario === 'client-tool-reload') {
          const url = new URL(request.url)
          const parentRunId = stringField(body, 'parentRunId')
          const resume = resumeField(body)
          const stream = chat({
            adapter: clientToolAdapter,
            messages:
              url.searchParams.get('seed') === '1'
                ? [{ role: 'user', content: 'check timezone' }]
                : messagesField(body),
            tools: [getTimezoneDef],
            threadId,
            runId,
            ...(parentRunId ? { parentRunId } : {}),
            ...(resume ? { resume } : {}),
            middleware: [withPersistence(clientToolPersistence)],
          })
          if (url.searchParams.get('seed') === '1') {
            for await (const _ of stream) void _
            return Response.json({ runId, threadId, seeded: true })
          }
          return toServerSentEventsResponse(stream)
        }
        if (scenario === 'multi-iter-cut') {
          const parentRunId = stringField(body, 'parentRunId')
          const resume = resumeField(body)
          const stream = chat({
            adapter: multiIterCutAdapter,
            messages: messagesField(body),
            tools: [lookupPriceTool, buyItemTool],
            threadId,
            runId,
            ...(parentRunId ? { parentRunId } : {}),
            ...(resume ? { resume } : {}),
          })
          const resp = toServerSentEventsResponse(stream, {
            durability: { adapter: memoryStream(request) },
          })
          if (resume?.length || !resp.body) return resp
          // Close the first HTTP stream cleanly right after Iteration 1's
          // RUN_FINISHED(tool_calls) while draining the producer into memoryStream.
          const reader = resp.body.getReader()
          const decoder = new TextDecoder()
          let cutOnce = false
          const cutBody = new ReadableStream<Uint8Array>({
            async pull(controller) {
              const { done, value } = await reader.read()
              if (done) {
                controller.close()
                return
              }
              controller.enqueue(value)
              const text = decoder.decode(value, { stream: true })
              if (
                !cutOnce &&
                text.includes('RUN_FINISHED') &&
                text.includes('tool_calls')
              ) {
                cutOnce = true
                controller.close()
                void (async () => {
                  while (!(await reader.read()).done) {
                    // Drain producer so Iteration 2 writes its interrupt to memoryStream.
                  }
                })()
              }
            },
          })
          return new Response(cutBody, {
            status: resp.status,
            headers: resp.headers,
          })
        }
        const stream =
          scenario === 'interrupt'
            ? interruptRun(threadId, runId)
            : textRun(threadId, runId)
        return toServerSentEventsResponse(stream, {
          durability: { adapter: memoryStream(request) },
        })
      },

      // GET serves two jobs off one route, mirroring the production wiring:
      //
      // 1. Delivery replay — re-attach to an in-flight run by id
      //    (`?offset=-1&runId=…`). Detected via the durability adapter's
      //    `resumeFrom()`. Read-only: no producer stream is built.
      // 2. Server-authoritative hydration — the `persistence: true` client's mount
      //    probe (a plain `?threadId=` GET, no resume cursor). Returns a
      //    `reconstructChat`-shaped JSON; the `server-interrupt` scenario carries
      //    a pending approval so a fresh client re-prompts it from the server.
      GET: ({ request }) => {
        const scenario = scenarioOf(request)
        if (scenario === 'structured-output') {
          return reconstructChat(structuredOutputPersistence, request, {
            authorize: (threadId) => threadId.length > 0,
          })
        }
        if (scenario === 'harness-output') {
          return reconstructChat(harnessOutputPersistence, request, {
            authorize: (threadId) => threadId.length > 0,
          })
        }
        if (scenario === 'tool-error') {
          return reconstructChat(toolErrorPersistence, request, {
            authorize: (threadId) => threadId.length > 0,
          })
        }
        if (scenario === 'subagent-stopped') {
          return reconstructChat(subagentStoppedPersistence, request, {
            authorize: (threadId) => threadId.length > 0,
          })
        }
        if (scenario === 'stopped-progress') {
          return reconstructChat(stoppedProgressPersistence, request, {
            authorize: (threadId) => threadId.length > 0,
          })
        }
        if (scenario === 'usage') {
          return reconstructChat(usagePersistence, request, {
            authorize: (threadId) => threadId.length > 0,
            includeRuns: true,
          })
        }
        if (scenario === 'approval-reload') {
          const durability = memoryStream(request)
          if (durability.resumeFrom() !== null) {
            return resumeServerSentEventsResponse({ adapter: durability })
          }
          return reconstructChat(approvalReloadPersistence, request, {
            authorize: (threadId) => threadId.length > 0,
          })
        }
        if (scenario === 'approval-mid-continuation') {
          const url = new URL(request.url)
          const action = url.searchParams.get('action')
          const tid = url.searchParams.get('threadId') ?? 'default'
          if (action === 'status') {
            const gate = getMidContinuationGate(tid)
            return Response.json({
              toolStarted: gate.started,
              released: gate.released,
            })
          }
          if (action === 'release') {
            getMidContinuationGate(tid).release()
            return Response.json({ released: true })
          }
          const durability = memoryStream(request)
          if (durability.resumeFrom() !== null) {
            return resumeServerSentEventsResponse({ adapter: durability })
          }
          return reconstructChat(midContinuationPersistence, request, {
            authorize: (threadId) => threadId.length > 0,
          })
        }
        if (scenario === 'decline-llm-fail') {
          const url = new URL(request.url)
          if (url.searchParams.get('action') === 'status') {
            const tid = url.searchParams.get('threadId') ?? 'default'
            return Response.json({
              execCount: declineExecCounts.get(tid) ?? 0,
            })
          }
          return reconstructChat(declineFailPersistence, request, {
            authorize: (threadId) => threadId.length > 0,
          })
        }
        if (scenario === 'client-tool-reload') {
          return reconstructChat(clientToolPersistence, request, {
            authorize: (threadId) => threadId.length > 0,
          })
        }
        const durability = memoryStream(request)
        if (durability.resumeFrom() !== null) {
          return resumeServerSentEventsResponse({ adapter: durability })
        }
        const body =
          scenario === 'server-interrupt'
            ? serverInterruptReconstruction()
            : { messages: [], activeRun: null, interrupts: null }
        return new Response(JSON.stringify(body), {
          headers: {
            'content-type': 'application/json',
            'cache-control': 'no-store',
          },
        })
      },
    },
  },
})
