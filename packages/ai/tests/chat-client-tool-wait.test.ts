import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { chat } from '../src/activities/chat/index'
import { toolDefinition } from '../src/activities/chat/tools/tool-definition'
import { otelMiddleware } from '../src/middlewares/otel'
import { EventType } from '../src/types'
import { clientTool, collectChunks, createMockAdapter, ev } from './test-utils'
import { createFakeMeter, createFakeTracer } from './middlewares/fake-otel'
import type { ChatMiddleware } from '../src/activities/chat/middleware/types'
import type { StreamChunk } from '../src/types'

const ResultSchema = z.object({ value: z.string() })
const usage = { promptTokens: 5, completionTokens: 3, totalTokens: 8 }

function clientToolTurn(): Array<StreamChunk> {
  return [
    ev.runStarted(),
    ev.toolStart('call-1', 'ask_client'),
    ev.toolArgs('call-1', '{}'),
    ev.runFinished('tool_calls', 'run-1', usage),
  ]
}

function structuredTextTurn(value: string): Array<StreamChunk> {
  return [
    ev.runStarted(),
    ev.textStart(),
    ev.textContent(JSON.stringify({ value })),
    ev.textEnd(),
    ev.runFinished('stop'),
  ]
}

function createTerminalSpy() {
  const onFinish = vi.fn()
  const onAbort = vi.fn()
  const onError = vi.fn()
  const middleware: ChatMiddleware = {
    name: 'terminal-spy',
    onFinish,
    onAbort,
    onError,
  }

  return { middleware, onFinish, onAbort, onError }
}

function expectOnlyFinish({
  onFinish,
  onAbort,
  onError,
}: ReturnType<typeof createTerminalSpy>) {
  expect(onFinish).toHaveBeenCalledOnce()
  expect(onAbort).not.toHaveBeenCalled()
  expect(onError).not.toHaveBeenCalled()
}

function expectNoStructuredFinalization(chunks: Array<StreamChunk>) {
  const structuredChunks = chunks.filter(
    (chunk) =>
      chunk.type === EventType.CUSTOM &&
      (chunk.name === 'structured-output.start' ||
        chunk.name === 'structured-output.complete'),
  )
  expect(structuredChunks).toHaveLength(0)
  expect(chunks.some((chunk) => chunk.type === EventType.RUN_ERROR)).toBe(false)
}

function expectClientToolWait(chunks: Array<StreamChunk>) {
  expect(
    chunks.some(
      (chunk) =>
        chunk.type === EventType.RUN_FINISHED &&
        chunk.outcome?.type === 'interrupt' &&
        chunk.outcome.interrupts.some(
          (interrupt) =>
            interrupt.reason === 'tanstack:client_tool_execution' &&
            interrupt.toolCallId === 'call-1',
        ),
    ),
  ).toBe(true)
}

describe('client-tool wait lifecycle', () => {
  it('calls onFinish exactly once when a live client tool waits', async () => {
    const { adapter } = createMockAdapter({ iterations: [clientToolTurn()] })
    const terminal = createTerminalSpy()

    const chunks = await collectChunks(
      chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Ask the client' }],
        tools: [clientTool('ask_client')],
        middleware: [terminal.middleware],
      }),
    )

    expectClientToolWait(chunks)
    expectOnlyFinish(terminal)
    expect(terminal.onFinish.mock.calls[0]?.[1]).toMatchObject({
      finishReason: 'tool_calls',
      content: '',
      usage,
    })
  })

  it('calls onFinish exactly once for a pending client tool early return', async () => {
    const { adapter, calls } = createMockAdapter({ iterations: [] })
    const terminal = createTerminalSpy()

    const chunks = await collectChunks(
      chat({
        threadId: 'thread-1',
        adapter,
        messages: [
          { role: 'user', content: 'Ask the client' },
          {
            role: 'assistant',
            content: '',
            toolCalls: [
              {
                id: 'call-1',
                type: 'function' as const,
                function: { name: 'ask_client', arguments: '{}' },
              },
            ],
          },
        ],
        tools: [clientTool('ask_client')],
        middleware: [terminal.middleware],
      }),
    )

    expect(calls).toHaveLength(0)
    expectClientToolWait(chunks)
    expectOnlyFinish(terminal)
    expect(terminal.onFinish.mock.calls[0]?.[1]).toMatchObject({
      finishReason: null,
      content: '',
      usage: undefined,
    })
  })

  it('stops before the agent loop when a pending interrupt boundary fails', async () => {
    const { adapter, calls } = createMockAdapter({ iterations: [] })
    const terminal = createTerminalSpy()
    const interruptFailure = new Error('Interrupt persistence failed')
    const failInterruptBoundary: ChatMiddleware = {
      name: 'fail-interrupt-boundary',
      onChunk(_context, chunk) {
        if (
          chunk.type === EventType.RUN_FINISHED &&
          chunk.outcome?.type === 'interrupt'
        ) {
          throw interruptFailure
        }
      },
    }

    const chunks = await collectChunks(
      chat({
        threadId: 'thread-1',
        adapter,
        messages: [
          { role: 'user', content: 'Ask the client' },
          {
            role: 'assistant',
            content: '',
            toolCalls: [
              {
                id: 'call-1',
                type: 'function' as const,
                function: { name: 'ask_client', arguments: '{}' },
              },
            ],
          },
        ],
        tools: [clientTool('ask_client')],
        middleware: [failInterruptBoundary, terminal.middleware],
      }),
    )

    expect(calls).toHaveLength(0)
    expect(chunks).toEqual([
      expect.objectContaining({ type: EventType.RUN_STARTED }),
      expect.objectContaining({
        type: EventType.RUN_ERROR,
        message: interruptFailure.message,
      }),
    ])
    expect(terminal.onError).toHaveBeenCalledOnce()
    expect(terminal.onError.mock.calls[0]?.[1].error).toMatchObject({
      message: interruptFailure.message,
      code: 'server',
      cause: interruptFailure,
    })
    expect(terminal.onFinish).not.toHaveBeenCalled()
    expect(terminal.onAbort).not.toHaveBeenCalled()
  })

  it('ends OpenTelemetry spans and records duration while waiting', async () => {
    const { adapter } = createMockAdapter({ iterations: [clientToolTurn()] })
    const fakeTracer = createFakeTracer()
    const fakeMeter = createFakeMeter()

    await collectChunks(
      chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Ask the client' }],
        tools: [clientTool('ask_client')],
        middleware: [
          otelMiddleware({
            tracer: fakeTracer.tracer,
            meter: fakeMeter.meter,
          }),
        ],
      }),
    )

    // The client runs the tool, so the server records no execute_tool span.
    expect(fakeTracer.spans.map((span) => span.name)).toEqual([
      'chat test-model',
      'chat test-model #0',
    ])
    expect(fakeTracer.spans.every((span) => span.ended)).toBe(true)
    expect(
      fakeMeter.records.filter(
        (record) => record.name === 'gen_ai.client.operation.duration',
      ),
    ).toHaveLength(1)
    expect(
      fakeMeter.records.filter(
        (record) => record.name === 'gen_ai.client.token.usage',
      ),
    ).toHaveLength(2)
  })
})

describe('client-tool wait with structured output', () => {
  it('does not harvest native-combined output before the client result', async () => {
    const structuredOutput = vi.fn(async () => ({
      data: { value: 'premature' },
      rawText: '{"value":"premature"}',
    }))
    const { adapter } = createMockAdapter({
      iterations: [clientToolTurn()],
      structuredOutput,
      supportsCombinedToolsAndSchema: true,
    })
    const terminal = createTerminalSpy()

    const chunks = await collectChunks(
      chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Ask the client' }],
        tools: [clientTool('ask_client')],
        outputSchema: ResultSchema,
        stream: true,
        middleware: [terminal.middleware],
      }),
    )

    expect(structuredOutput).not.toHaveBeenCalled()
    expectNoStructuredFinalization(chunks)
    expectOnlyFinish(terminal)
  })

  it('does not call fallback finalization before the client result', async () => {
    const structuredOutput = vi.fn(async () => ({
      data: { value: 'premature' },
      rawText: '{"value":"premature"}',
    }))
    const { adapter } = createMockAdapter({
      iterations: [clientToolTurn()],
      structuredOutput,
    })
    const terminal = createTerminalSpy()

    const chunks = await collectChunks(
      chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Ask the client' }],
        tools: [clientTool('ask_client')],
        outputSchema: ResultSchema,
        stream: true,
        middleware: [terminal.middleware],
      }),
    )

    expect(structuredOutput).not.toHaveBeenCalled()
    expectNoStructuredFinalization(chunks)
    expectOnlyFinish(terminal)
  })

  it('completes structured output in the next invocation with the client result', async () => {
    const { adapter, calls } = createMockAdapter({
      iterations: [structuredTextTurn('client-result')],
      supportsCombinedToolsAndSchema: true,
    })

    const chunks = await collectChunks(
      chat({
        threadId: 'thread-1',
        adapter,
        messages: [
          { role: 'user', content: 'Ask the client' },
          {
            role: 'assistant',
            content: '',
            toolCalls: [
              {
                id: 'call-1',
                type: 'function' as const,
                function: { name: 'ask_client', arguments: '{}' },
              },
            ],
          },
          {
            role: 'tool',
            content: '{"value":"client-result"}',
            toolCallId: 'call-1',
          },
        ],
        tools: [clientTool('ask_client')],
        outputSchema: ResultSchema,
        stream: true,
      }),
    )

    expect(calls).toHaveLength(1)
    expect(calls[0]?.messages.some((message) => message.role === 'tool')).toBe(
      true,
    )

    const complete = chunks.find(
      (chunk) =>
        chunk.type === EventType.CUSTOM &&
        chunk.name === 'structured-output.complete',
    )
    expect(complete).toBeDefined()
    if (
      complete?.type !== EventType.CUSTOM ||
      complete.name !== 'structured-output.complete'
    ) {
      throw new Error('Expected structured-output.complete')
    }
    expect(complete.value.object).toEqual({ value: 'client-result' })
    expect(chunks.some((chunk) => chunk.type === EventType.RUN_ERROR)).toBe(
      false,
    )
  })

  it('keeps a waiting client tool pending past a stray assistant row with toolCallId', async () => {
    const gate = toolDefinition({
      name: 'gate',
      description: 'Approved server tool',
      inputSchema: z.object({}),
      needsApproval: true,
    }).server(() => 'ran')
    const ask = clientTool('ask')
    const { adapter, calls } = createMockAdapter({
      iterations: [
        [
          ev.runStarted(),
          ev.textStart(),
          ev.textContent('unexpected extra call'),
          ev.textEnd(),
          ev.runFinished('stop'),
        ],
      ],
    })

    const chunks = await collectChunks(
      chat({
        runId: 'run-2',
        threadId: 'thread-stray',
        adapter,
        messages: [
          { id: 'u1', role: 'user', content: 'Go' },
          {
            id: 'a1',
            role: 'assistant',
            content: null,
            toolCalls: [
              {
                id: 'gate-0',
                type: 'function' as const,
                function: { name: 'gate', arguments: '{}' },
              },
              {
                id: 'client-0',
                type: 'function' as const,
                function: { name: 'ask', arguments: '{}' },
              },
            ],
          },
          {
            role: 'assistant',
            toolCallId: 'gate-0',
            content: 'A stray row.',
          },
          {
            id: 'stored-gate-0',
            role: 'tool',
            toolCallId: 'gate-0',
            content: JSON.stringify({
              approved: true,
              pendingExecution: true,
              message: 'User approved this action',
            }),
            metadata: { tanstack: { toolResultKind: 'approval' } },
          },
        ],
        tools: [gate, ask],
      }),
    )

    expect(calls).toHaveLength(0)
    expect(
      chunks.some(
        (chunk) =>
          chunk.type === EventType.RUN_FINISHED &&
          chunk.outcome?.type === 'interrupt' &&
          chunk.outcome.interrupts.some(
            (interrupt) =>
              interrupt.reason === 'tanstack:client_tool_execution' &&
              interrupt.toolCallId === 'client-0',
          ) &&
          chunk.outcome.interrupts.every(
            (interrupt) => interrupt.toolCallId !== 'gate-0',
          ),
      ),
    ).toBe(true)
    // The stored approval reply is the approval: the approved tool runs.
    expect(
      chunks.some(
        (chunk) =>
          chunk.type === EventType.TOOL_CALL_RESULT &&
          chunk.toolCallId === 'gate-0' &&
          chunk.content === 'ran',
      ),
    ).toBe(true)
  })

  // An assistant row that declares its own calls is a turn, even when it also
  // carries a toolCallId. Its `-segment-N` rows still belong to that turn.
  it.each([
    { name: 'alone', earlierTurn: false, segment: false },
    { name: 'before a text segment', earlierTurn: false, segment: true },
    {
      name: 'before a text segment and after an answered turn',
      earlierTurn: true,
      segment: true,
    },
  ])(
    'keeps the client call of an assistant row with a toolCallId pending: $name',
    async ({ earlierTurn, segment }) => {
      const ask = clientTool('ask')
      const { adapter, calls } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textStart(),
            ev.textContent('unexpected extra call'),
            ev.textEnd(),
            ev.runFinished('stop'),
          ],
        ],
      })
      const askCall = (id: string) => ({
        id,
        type: 'function' as const,
        function: { name: 'ask', arguments: '{}' },
      })

      const chunks = await collectChunks(
        chat({
          runId: 'run-3',
          threadId: 'thread-stray-with-calls',
          adapter,
          messages: [
            { id: 'u1', role: 'user', content: 'Go' },
            ...(earlierTurn
              ? [
                  {
                    id: 'a0',
                    role: 'assistant' as const,
                    content: null,
                    toolCalls: [askCall('answered-0')],
                  },
                  {
                    id: 'stored-answered-0',
                    role: 'tool' as const,
                    toolCallId: 'answered-0',
                    content: 'ok',
                  },
                ]
              : []),
            {
              id: 'a1',
              role: 'assistant',
              content: null,
              toolCallId: 'stray-0',
              toolCalls: [askCall('client-0')],
            },
            ...(segment
              ? [
                  {
                    id: 'a1-segment-1',
                    role: 'assistant' as const,
                    content: 'Waiting for you.',
                  },
                ]
              : []),
          ],
          tools: [ask],
        }),
      )

      expect(calls).toHaveLength(0)
      expect(
        chunks.flatMap((chunk) =>
          chunk.type === EventType.RUN_FINISHED &&
          chunk.outcome?.type === 'interrupt'
            ? chunk.outcome.interrupts.map((interrupt) => interrupt.toolCallId)
            : [],
        ),
      ).toEqual(['client-0'])
    },
  )

  // The first row of a split turn can be a stray row. Its segments still
  // belong to one turn, so a later segment does not drop an earlier call.
  it.each([
    { name: 'as the first turn', earlierTurn: false, straySegment: false },
    { name: 'after an answered turn', earlierTurn: true, straySegment: false },
    { name: 'with a stray segment', earlierTurn: false, straySegment: true },
  ])(
    'keeps the client call of a segment after a text-only stray root pending: $name',
    async ({ earlierTurn, straySegment }) => {
      const { adapter, calls } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textStart(),
            ev.textContent('unexpected extra call'),
            ev.textEnd(),
            ev.runFinished('stop'),
          ],
        ],
      })
      const askCall = (id: string) => ({
        id,
        type: 'function' as const,
        function: { name: 'ask', arguments: '{}' },
      })

      const chunks = await collectChunks(
        chat({
          runId: 'run-4',
          threadId: 'thread-stray-root',
          adapter,
          messages: [
            { id: 'u1', role: 'user', content: 'Go' },
            ...(earlierTurn
              ? [
                  {
                    id: 'a0',
                    role: 'assistant' as const,
                    content: null,
                    toolCalls: [askCall('answered-0')],
                  },
                  {
                    id: 'stored-answered-0',
                    role: 'tool' as const,
                    toolCallId: 'answered-0',
                    content: 'ok',
                  },
                ]
              : []),
            {
              id: 'a1',
              role: 'assistant',
              toolCallId: 'stray-0',
              content: 'Let me ask.',
            },
            ...(straySegment
              ? [
                  {
                    id: 'a1-segment-1',
                    role: 'assistant' as const,
                    toolCallId: 'stray-1',
                    content: 'One more thing.',
                  },
                ]
              : []),
            {
              id: 'a1-segment-2',
              role: 'assistant',
              content: null,
              toolCalls: [askCall('client-0')],
            },
            {
              id: 'a1-segment-3',
              role: 'assistant',
              content: 'Waiting for you.',
            },
          ],
          tools: [clientTool('ask')],
        }),
      )

      expect(calls).toHaveLength(0)
      expect(
        chunks.flatMap((chunk) =>
          chunk.type === EventType.RUN_FINISHED &&
          chunk.outcome?.type === 'interrupt'
            ? chunk.outcome.interrupts.map((interrupt) => interrupt.toolCallId)
            : [],
        ),
      ).toEqual(['client-0'])
    },
  )

  // Any stray row since the last turn can be the root of the next split turn. A
  // stray segment of an open turn is not a root.
  it.each([
    {
      name: 'the first stray root',
      strayIds: ['s1', 's2'],
      rowIds: ['s1-segment-1', 's1-segment-2'],
    },
    {
      name: 'the second stray root',
      strayIds: ['s1', 's2'],
      rowIds: ['s2-segment-1', 's2-segment-2'],
    },
    {
      name: 'a turn named after a stray segment of an open turn',
      strayIds: ['a0-segment-1'],
      rowIds: ['a0-segment-1-segment-1', 'a0-segment-1-segment-1-segment-1'],
    },
  ])(
    'keeps the client call of a split turn after stray rows pending: $name',
    async ({ strayIds, rowIds }) => {
      const { adapter, calls } = createMockAdapter({
        iterations: [
          [
            ev.runStarted(),
            ev.textStart(),
            ev.textContent('unexpected extra call'),
            ev.textEnd(),
            ev.runFinished('stop'),
          ],
        ],
      })

      const chunks = await collectChunks(
        chat({
          runId: 'run-6',
          threadId: 'thread-stray-rows',
          adapter,
          messages: [
            { id: 'u1', role: 'user', content: 'Go' },
            { id: 'a0', role: 'assistant', content: 'Hello.' },
            ...strayIds.map((id) => ({
              id,
              role: 'assistant' as const,
              toolCallId: `call-${id}`,
              content: 'A stray row.',
            })),
            {
              id: rowIds[0],
              role: 'assistant',
              content: null,
              toolCalls: [
                {
                  id: 'client-0',
                  type: 'function' as const,
                  function: { name: 'ask', arguments: '{}' },
                },
              ],
            },
            {
              id: rowIds[1],
              role: 'assistant',
              content: 'Waiting for you.',
            },
          ],
          tools: [clientTool('ask')],
        }),
      )

      expect(calls).toHaveLength(0)
      expect(
        chunks.flatMap((chunk) =>
          chunk.type === EventType.RUN_FINISHED &&
          chunk.outcome?.type === 'interrupt'
            ? chunk.outcome.interrupts.map((interrupt) => interrupt.toolCallId)
            : [],
        ),
      ).toEqual(['client-0'])
    },
  )

  it('does not carry a stray root past a user turn', async () => {
    const { adapter, calls } = createMockAdapter({
      iterations: [
        [
          ev.runStarted(),
          ev.textStart(),
          ev.textContent('Done.'),
          ev.textEnd(),
          ev.runFinished('stop'),
        ],
      ],
    })

    await collectChunks(
      chat({
        runId: 'run-5',
        threadId: 'thread-closed-stray-root',
        adapter,
        messages: [
          {
            id: 'a1',
            role: 'assistant',
            toolCallId: 'stray-0',
            content: 'A stray row.',
          },
          { id: 'u1', role: 'user', content: 'Go' },
          {
            id: 'a1-segment-1',
            role: 'assistant',
            content: null,
            toolCalls: [
              {
                id: 'orphan-0',
                type: 'function' as const,
                function: { name: 'ask', arguments: '{}' },
              },
            ],
          },
          { id: 'a1-segment-2', role: 'assistant', content: 'Moving on.' },
        ],
        tools: [clientTool('ask')],
      }),
    )

    expect(calls).toHaveLength(1)
  })
})
