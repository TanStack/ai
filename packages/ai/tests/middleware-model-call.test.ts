import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { chat } from '../src/activities/chat/index'
import { maxIterations } from '../src/activities/chat/agent-loop-strategies'
import { tanstackMetadata } from '../src/utilities/merge-metadata'
import { EventType } from '../src/types'
import {
  collectChunks,
  createMockAdapter,
  ev,
  getDeltas,
  serverTool,
} from './test-utils'
import type { ChatMiddleware } from '../src/activities/chat/middleware/types'
import type { AgentLoopStrategy, StreamChunk } from '../src/types'

/** A model turn that answers with one text message. */
const modelAnswer = (text: string) => [
  ev.runStarted(),
  ev.textStart(),
  ev.textContent(text),
  ev.textEnd(),
  ev.runFinished('stop'),
]

function runChat({
  middleware,
  iterations,
  executed = [],
  agentLoopStrategy,
}: {
  middleware: Array<ChatMiddleware>
  iterations: Array<ReturnType<typeof modelAnswer>>
  executed?: Array<unknown>
  agentLoopStrategy?: AgentLoopStrategy
}) {
  const { adapter, calls } = createMockAdapter({ iterations })
  const stream = chat({
    adapter,
    messages: [{ role: 'user', content: 'Look it up.' }],
    threadId: 'thread-1',
    tools: [
      serverTool('lookup', (args) => {
        executed.push(args)
        return 'found'
      }),
    ],
    middleware,
    ...(agentLoopStrategy && { agentLoopStrategy }),
  })
  return { chunks: collectChunks(stream), calls, executed }
}

const answerOnce = (
  name: string,
  turn: NonNullable<
    Awaited<ReturnType<NonNullable<ChatMiddleware['onBeforeModelCall']>>>
  >,
): ChatMiddleware => {
  let answered = false
  return {
    name,
    onBeforeModelCall() {
      if (answered) return undefined
      answered = true
      return turn
    },
  }
}

const finishedOf = (chunks: Array<StreamChunk>) =>
  chunks.filter((chunk) => chunk.type === EventType.RUN_FINISHED)

describe('onBeforeModelCall', () => {
  it('runs the tool calls of a resolved turn, then calls the model', async () => {
    const run = runChat({
      middleware: [
        answerOnce('rules', {
          toolCalls: [
            {
              name: 'lookup',
              input: { q: 'tanstack' },
              metadata: { openaiUserTool: 'computer' },
            },
          ],
        }),
      ],
      iterations: [modelAnswer('Found it.')],
    })

    const chunks = await run.chunks
    expect(run.executed).toEqual([{ q: 'tanstack' }])
    expect(run.calls).toHaveLength(1)
    expect(getDeltas(chunks)).toEqual(['Found it.'])
    const assistant = run.calls[0]!.messages.find(
      (message) => message.role === 'assistant',
    )
    expect(assistant?.toolCalls).toEqual([
      expect.objectContaining({
        function: expect.objectContaining({
          name: 'lookup',
          arguments: '{"q":"tanstack"}',
        }),
        metadata: expect.objectContaining({ openaiUserTool: 'computer' }),
      }),
    ])
    expect(
      run.calls[0]!.messages.some(
        (message) => message.role === 'tool' && message.content === 'found',
      ),
    ).toBe(true)
  })

  it('sets TOOL_CALL_START.parentMessageId to the stored assistant id', async () => {
    const run = runChat({
      middleware: [
        answerOnce('rules', {
          toolCalls: [{ name: 'lookup', input: { q: 'tanstack' } }],
        }),
      ],
      iterations: [modelAnswer('Found it.')],
    })

    const chunks = await run.chunks
    const start = chunks.find(
      (chunk) => chunk.type === EventType.TOOL_CALL_START,
    )
    expect(start?.type).toBe(EventType.TOOL_CALL_START)
    if (start?.type !== EventType.TOOL_CALL_START) return
    const assistant = run.calls[0]!.messages.find(
      (message) => message.role === 'assistant',
    )
    expect(start.parentMessageId).toBe(assistant?.id)
    expect(assistant?.id).toEqual(expect.stringMatching(/^msg-/))
  })

  it('ends the run with a resolved text turn and names the middleware', async () => {
    const run = runChat({
      middleware: [answerOnce('rules', { text: 'Nothing to look up.' })],
      iterations: [],
    })

    const chunks = await run.chunks
    expect(run.calls).toHaveLength(0)
    expect(getDeltas(chunks)).toEqual(['Nothing to look up.'])
    const finished = finishedOf(chunks)
    expect(
      finished.map((chunk) => tanstackMetadata(chunk)?.answeredBy),
    ).toEqual(['rules'])
  })

  it('lets the first middleware with a turn answer the call', async () => {
    let laterCalls = 0
    const run = runChat({
      middleware: [
        answerOnce('first', { text: 'First.' }),
        {
          name: 'later',
          onBeforeModelCall() {
            laterCalls++
            return { text: 'Later.' }
          },
        },
      ],
      iterations: [],
    })

    expect(getDeltas(await run.chunks)).toEqual(['First.'])
    expect(laterCalls).toBe(0)
  })

  it('rejects a tool turn with no calls', async () => {
    const run = runChat({
      middleware: [answerOnce('rules', { toolCalls: [] })],
      iterations: [modelAnswer('From the model.')],
    })

    await expect(run.chunks).rejects.toThrow('returned no tool calls')
  })

  it('calls the model when every middleware returns nothing', async () => {
    const run = runChat({
      middleware: [{ name: 'pass', onBeforeModelCall: () => undefined }],
      iterations: [modelAnswer('From the model.')],
    })

    const chunks = await run.chunks
    expect(run.calls).toHaveLength(1)
    expect(getDeltas(chunks)).toEqual(['From the model.'])
    expect(tanstackMetadata(finishedOf(chunks)[0]!)?.answeredBy).toBe(undefined)
  })

  it('counts a resolved turn as an iteration', async () => {
    const run = runChat({
      middleware: [
        answerOnce('rules', {
          toolCalls: [{ name: 'lookup', input: { q: 'tanstack' } }],
        }),
      ],
      iterations: [modelAnswer('Not reached.')],
      agentLoopStrategy: maxIterations(1),
    })

    await run.chunks
    expect(run.executed).toEqual([{ q: 'tanstack' }])
    expect(run.calls).toHaveLength(0)
  })

  it('gives the hook the messages that the model call sends', async () => {
    let seen: unknown
    const run = runChat({
      middleware: [
        {
          name: 'short-view',
          onConfig: (ctx) =>
            ctx.phase === 'beforeModel'
              ? { providerMessages: [{ role: 'user', content: 'Short view.' }] }
              : undefined,
        },
        {
          name: 'rules',
          onBeforeModelCall: (_ctx, { messages }) => {
            seen = messages.map((message) => message.content)
            return { text: 'Done.' }
          },
        },
      ],
      iterations: [],
    })

    await run.chunks
    expect(seen).toEqual(['Short view.'])
  })

  it('answers event-sourced structured output with the text as JSON', async () => {
    const { adapter, calls } = createMockAdapter({
      supportsCombinedToolsAndSchema: true,
      combinedStructuredOutputSource: 'event',
    })

    const result = await chat({
      adapter,
      messages: [{ role: 'user', content: 'Count.' }],
      threadId: 'thread-1',
      outputSchema: z.object({ count: z.number() }),
      middleware: [answerOnce('rules', { text: '{"count":3}' })],
    })

    expect(result).toEqual({ count: 3 })
    expect(calls).toHaveLength(0)
  })

  it('starts no model call when the hook aborts the run', async () => {
    const run = runChat({
      middleware: [
        {
          name: 'stop',
          onBeforeModelCall: (ctx) => {
            ctx.abort('not needed')
          },
        },
      ],
      iterations: [modelAnswer('Not reached.')],
    })

    await run.chunks
    expect(run.calls).toHaveLength(0)
  })

  it('keeps parentRunId on the start of a resolved turn', async () => {
    const { adapter } = createMockAdapter({ iterations: [] })
    const chunks = await collectChunks(
      chat({
        adapter,
        messages: [{ role: 'user', content: 'Hi.' }],
        threadId: 'thread-1',
        parentRunId: 'run-parent',
        middleware: [answerOnce('rules', { text: 'Hello.' })],
      }),
    )

    expect(
      chunks.find((chunk) => chunk.type === EventType.RUN_STARTED),
    ).toMatchObject({ parentRunId: 'run-parent' })
  })
})
