import { describe, expect, it, vi } from 'vitest'
import {
  EventType,
  INTERRUPT_BINDING_VERSION,
  canonicalInterruptJson,
  convertSchemaToJsonSchema,
  digestInterruptJson,
  hashSchemaInput,
  normalizeApprovalSchema,
  toolDefinition,
} from '@tanstack/ai/client'
import { z } from 'zod'
import { ChatClient } from '../src/chat-client'
import type { ResumableConnectConnectionAdapter } from '../src/connection-adapters'
import type { StreamChunk } from '@tanstack/ai/client'

const cartTool = toolDefinition({
  name: 'addToCart',
  description: 'Add to cart',
  inputSchema: z.object({ guitarId: z.string() }),
  needsApproval: true,
}).client((args) => ({ success: true, ...args }))

type RunContext = { runId?: string; threadId?: string } | undefined

function approvalRun(context: RunContext): Array<StreamChunk> {
  const approval = normalizeApprovalSchema(undefined, cartTool.inputSchema)
  const input = { guitarId: '1' }
  const runId = context?.runId ?? 'r1'
  const threadId = context?.threadId ?? 't1'
  return [
    { type: EventType.RUN_STARTED, runId, threadId, timestamp: 1 },
    {
      type: EventType.RUN_FINISHED,
      runId,
      threadId,
      timestamp: 2,
      outcome: {
        type: 'interrupt',
        interrupts: [
          {
            id: 'approval_tc1',
            reason: 'tool_call',
            toolCallId: 'tc1',
            responseSchema: approval.responseSchema,
            metadata: {
              kind: 'approval',
              toolName: 'addToCart',
              input,
              'tanstack:interruptBinding': {
                kind: 'tool-approval',
                interruptId: 'approval_tc1',
                interruptedRunId: runId,
                generation: 0,
                toolName: 'addToCart',
                toolCallId: 'tc1',
                originalArgs: input,
                inputSchemaHash: hashSchemaInput(cartTool.inputSchema),
                approvalSchemaHash: approval.approvalSchemaHash,
                responseSchemaHash: approval.responseSchemaHash,
              },
            },
          },
        ],
      },
    },
  ]
}

/** The resumed run: the server may commit the answer, then the model fails. */
function failedContinuation(
  context: RunContext,
  committed: boolean,
): Array<StreamChunk> {
  const runId = context?.runId ?? 'r2'
  const threadId = context?.threadId ?? 't1'
  return [
    { type: EventType.RUN_STARTED, runId, threadId, timestamp: 3 },
    ...(committed
      ? [
          {
            type: EventType.CUSTOM,
            name: 'interrupts:committed',
            value: { interruptIds: ['approval_tc1'] },
            timestamp: 4,
          } as StreamChunk,
        ]
      : []),
    {
      type: EventType.RUN_ERROR,
      runId,
      threadId,
      message: 'provider 500',
      timestamp: 5,
    } as StreamChunk,
  ]
}

function connectionFor(committed: boolean) {
  let call = 0
  const connection: ResumableConnectConnectionAdapter = {
    async *connect(_messages, _data, _signal, context) {
      const chunks =
        call++ === 0
          ? approvalRun(context)
          : failedContinuation(context, committed)
      for (const chunk of chunks) yield chunk
    },
    joinRun: async function* () {},
  }
  return connection
}

async function approveAndSettle(client: ChatClient<Array<typeof cartTool>>) {
  await client.sendMessage('add the guitar')
  const interrupt = client.getInterrupts()[0]
  if (interrupt?.kind !== 'tool-approval') throw new Error('no approval')
  interrupt.resolveInterrupt(true)
  await vi.waitFor(() => {
    expect(client.getInterruptState().resuming).toBe(false)
    expect(client.getIsLoading()).toBe(false)
  })
}

describe('an approval that the server committed before the model failed', () => {
  it('does not show the approval again', async () => {
    const client = new ChatClient({
      connection: connectionFor(true),
      threadId: 't1',
      tools: [cartTool],
    })

    await approveAndSettle(client)

    expect(client.getInterrupts()).toEqual([])
    expect(client.getResumeState()).toBeNull()
  })

  it('shows the approval again when the server did not commit it', async () => {
    const client = new ChatClient({
      connection: connectionFor(false),
      threadId: 't1',
      tools: [cartTool],
    })

    await approveAndSettle(client)

    expect(client.getInterrupts().map((item) => item.id)).toEqual([
      'approval_tc1',
    ])
  })

  it('asks the server for the state when persistence is on and no signal came', async () => {
    const connection = connectionFor(false)
    const hydrate = vi.fn(async () => ({
      messages: [],
      activeRun: null,
      // The server did use the answer: nothing is pending.
      interrupts: null,
    }))
    const client = new ChatClient({
      connection: { ...connection, hydrate },
      threadId: 't1',
      tools: [cartTool],
      persistence: true,
    })
    client.attach()
    await vi.waitFor(() => expect(hydrate).toHaveBeenCalledTimes(1))

    await approveAndSettle(client)

    await vi.waitFor(() => expect(hydrate).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(client.getInterrupts()).toEqual([]))
    client.dispose()
  })
})

describe('a client tool answer that the server did not commit', () => {
  const askTool = toolDefinition({
    name: 'ask',
    description: 'Ask user',
    inputSchema: z.object({ question: z.string() }),
    outputSchema: z.object({ answer: z.string() }),
  }).client()
  const askResponseSchema =
    convertSchemaToJsonSchema(askTool.outputSchema) ?? {}
  const askOutputSchemaHash = hashSchemaInput(askTool.outputSchema)
  const askResponseSchemaHash = digestInterruptJson(
    canonicalInterruptJson(askResponseSchema),
  )

  type Attempt = 'refuse' | 'throw' | 'ok'

  // The first call ends with a client-tool interrupt. Each later call (one per
  // submission attempt) follows `attempts` in order.
  function clientToolConnection(attempts: Array<Attempt>) {
    let call = 0
    let initialRunId = ''
    const connection: ResumableConnectConnectionAdapter = {
      async *connect(_messages, _data, _signal, context) {
        call += 1
        const runId = context?.runId ?? `r${call}`
        const threadId = context?.threadId ?? 't1'
        if (call === 1) {
          initialRunId = runId
          yield { type: EventType.RUN_STARTED, runId, threadId, timestamp: 1 }
          yield {
            type: EventType.TOOL_CALL_START,
            toolCallId: 'tc_ask',
            toolCallName: 'ask',
            timestamp: 2,
          }
          yield {
            type: EventType.TOOL_CALL_ARGS,
            toolCallId: 'tc_ask',
            delta: '{"question":"Where?"}',
            timestamp: 3,
          }
          yield {
            type: EventType.TOOL_CALL_END,
            toolCallId: 'tc_ask',
            toolCallName: 'ask',
            input: { question: 'Where?' },
            timestamp: 4,
          }
          yield {
            type: EventType.RUN_FINISHED,
            runId,
            threadId,
            timestamp: 5,
            outcome: {
              type: 'interrupt',
              interrupts: [
                {
                  id: 'client_tool_tc_ask',
                  reason: 'tanstack:client_tool_execution',
                  toolCallId: 'tc_ask',
                  responseSchema: askResponseSchema,
                  metadata: {
                    kind: 'client_tool',
                    toolName: 'ask',
                    input: { question: 'Where?' },
                    'tanstack:interruptBinding': {
                      v: INTERRUPT_BINDING_VERSION,
                      kind: 'client-tool-execution',
                      interruptId: 'client_tool_tc_ask',
                      interruptedRunId: runId,
                      generation: 0,
                      toolName: 'ask',
                      toolCallId: 'tc_ask',
                      outputSchemaHash: askOutputSchemaHash,
                      responseSchemaHash: askResponseSchemaHash,
                    },
                  },
                },
              ],
            },
          }
          return
        }
        const attempt = attempts[call - 2]
        if (attempt === 'throw') {
          throw new TypeError('fetch failed')
        }
        yield { type: EventType.RUN_STARTED, runId, threadId, timestamp: 10 }
        if (attempt === 'ok') {
          yield {
            type: EventType.CUSTOM,
            name: 'interrupts:committed',
            value: { interruptIds: ['client_tool_tc_ask'] },
            timestamp: 11,
          } as StreamChunk
          yield {
            type: EventType.RUN_FINISHED,
            runId,
            threadId,
            timestamp: 12,
          } as StreamChunk
          return
        }
        yield {
          type: EventType.RUN_ERROR,
          runId,
          threadId,
          message: 'Server rejected answer',
          timestamp: 11,
          metadata: {
            tanstack: {
              interruptErrors: [
                {
                  scope: 'item',
                  threadId,
                  interruptedRunId: initialRunId,
                  generation: 0,
                  interruptId: 'client_tool_tc_ask',
                  code: 'invalid-payload',
                  message: 'Server rejected answer',
                  source: 'server',
                  retryable: true,
                },
              ],
            },
          },
        } as StreamChunk
      },
      joinRun: async function* () {},
    }
    return connection
  }

  it('ignores a client tool answer after disposal with a pending interrupt', async () => {
    const connection = clientToolConnection(['ok'])
    const connect = vi.spyOn(connection, 'connect')
    const client = new ChatClient({
      connection,
      threadId: 't1',
      tools: [askTool],
    })
    await client.sendMessage('Go.')
    expect(client.getInterruptDescriptors()).toMatchObject([
      { reason: 'tanstack:client_tool_execution', toolCallId: 'tc_ask' },
    ])
    client.dispose()
    const messages = structuredClone(client.getMessages())
    await client.addToolResult({
      toolCallId: 'tc_ask',
      tool: 'ask',
      output: { answer: 'Nowhere' },
    })
    expect(client.getMessages()).toEqual(messages)
    expect(connect).toHaveBeenCalledTimes(1)
  })

  async function answerAndSettle(attempts: Array<Attempt>) {
    const client = new ChatClient({
      connection: clientToolConnection(attempts),
      threadId: 't1',
      tools: [askTool],
    })
    await client.sendMessage('Go.')
    const parts = () => client.getMessages().flatMap((m) => m.parts)
    const getToolCall = () => {
      const part = parts().find(
        (p) => p.type === 'tool-call' && p.id === 'tc_ask',
      )
      if (part?.type !== 'tool-call') throw new Error('missing tool-call')
      return part
    }
    const getToolResult = () =>
      parts().find((p) => p.type === 'tool-result' && p.toolCallId === 'tc_ask')
    const settle = () =>
      vi.waitFor(() => {
        expect(client.getInterruptState().resuming).toBe(false)
        expect(client.getIsLoading()).toBe(false)
      })

    expect(getToolCall()).not.toHaveProperty('output')
    const initialState = getToolCall().state
    await client
      .addToolResult({
        toolCallId: 'tc_ask',
        tool: 'ask',
        output: { answer: 'Nowhere' },
      })
      .catch(() => {})
    await settle()
    return { client, getToolCall, getToolResult, initialState, settle }
  }

  for (const attempt of ['refuse', 'throw'] as const) {
    it(`removes the answer from the tool-call when the continuation fails (${attempt})`, async () => {
      const { client, getToolCall, getToolResult, initialState } =
        await answerAndSettle([attempt])

      // The interrupt is open again, so the user can answer once more.
      expect(client.getInterruptDescriptors().map((d) => d.id)).toEqual([
        'client_tool_tc_ask',
      ])
      expect(getToolCall()).not.toHaveProperty('output')
      expect(getToolCall().state).toBe(initialState)
      expect(getToolResult()).toBeUndefined()
    })
  }

  it('puts the answer back when a retry after a failure succeeds', async () => {
    const { client, getToolCall, getToolResult, settle } =
      await answerAndSettle(['throw', 'ok'])
    expect(getToolCall()).not.toHaveProperty('output')

    client.retryInterrupts()
    await settle()

    expect(client.getInterruptDescriptors()).toHaveLength(0)
    expect(getToolCall()).toMatchObject({
      state: 'complete',
      output: { answer: 'Nowhere' },
    })
    expect(getToolResult()).toMatchObject({
      content: JSON.stringify({ answer: 'Nowhere' }),
      state: 'complete',
    })
  })
})
