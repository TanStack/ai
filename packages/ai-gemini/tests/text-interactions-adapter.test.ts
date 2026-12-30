import { beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { EventType, chat } from '@tanstack/ai'
import { resolveDebugOption } from '@tanstack/ai/adapter-internals'
import type { AdapterYieldChunk, ModelMessage, Tool } from '@tanstack/ai'
import { GeminiTextInteractionsAdapter } from '../src/experimental/text-interactions/adapter'
import { InteractionsApiError } from '../src/client/interactions'
import {
  codeExecutionTool,
  fileSearchTool,
  googleMapsTool,
  googleSearchRetrievalTool,
  googleSearchTool,
  urlContextTool,
} from '../src/tools'
import type { GeminiTextInteractionsProviderOptions } from '../src/experimental/text-interactions/adapter'
import type {
  GeminiInteractionsCustomEvent,
  GeminiInteractionsCustomEventValue,
} from '../src/experimental/text-interactions/events'

const mocks = vi.hoisted(() => {
  return {
    constructorSpy: vi.fn<(options: { apiKey: string }) => void>(),
    interactionsCreateSpy: vi.fn(),
  }
})

vi.mock('../src/client', () => {
  const { constructorSpy, interactionsCreateSpy } = mocks
  class MockGoogleGenAI {
    get interactions() {
      return { create: interactionsCreateSpy }
    }
    constructor(options: { apiKey: string }) {
      constructorSpy(options)
    }
  }

  return {
    createGoogleGenAI: (
      options: ConstructorParameters<typeof MockGoogleGenAI>[0],
    ) => new MockGoogleGenAI(options),
  }
})

const createAdapter = () =>
  new GeminiTextInteractionsAdapter({ apiKey: 'test-key' }, 'gemini-2.5-flash')

const mkStream = (events: Array<Record<string, unknown>>) => {
  return (async function* () {
    for (const event of events) {
      yield event
    }
  })()
}

const collectChunks = async (stream: AsyncIterable<AdapterYieldChunk>) => {
  const chunks: Array<AdapterYieldChunk> = []
  for await (const chunk of stream) {
    chunks.push(chunk)
  }
  return chunks
}

const testLogger = resolveDebugOption(false)

const fooJsonSchema = {
  type: 'object',
  properties: { foo: { type: 'string' } },
}

const structuredJsonStreamEvents = [
  {
    event_type: 'interaction.created',
    interaction: { id: 'int_structured_stream', status: 'in_progress' },
  },
  {
    event_type: 'step.delta',
    index: 0,
    delta: { type: 'text', text: '{"foo":' },
  },
  {
    event_type: 'step.delta',
    index: 0,
    delta: { type: 'text', text: '"bar"}' },
  },
  { event_type: 'step.stop', index: 0 },
  {
    event_type: 'interaction.completed',
    interaction: {
      id: 'int_structured_stream',
      status: 'completed',
    },
  },
]

const structuredCompleteEvent = (events: Array<AdapterYieldChunk>) =>
  events.find(
    (event) =>
      event.type === EventType.CUSTOM &&
      event.name === 'structured-output.complete',
  )

const runErrorEvent = (events: Array<AdapterYieldChunk>) =>
  events.find((event) => event.type === EventType.RUN_ERROR)

/** The error the Interactions client throws for a 429 from Google. */
const rateLimitError = () =>
  new InteractionsApiError(
    429,
    {
      error: {
        code: 429,
        message: 'Resource has been exhausted',
        status: 'RESOURCE_EXHAUSTED',
      },
    },
    undefined,
    new Headers({ 'content-type': 'application/json' }),
  )

describe('GeminiTextInteractionsAdapter', () => {
  beforeEach(() => {
    // `mockReset()` (vs `clearAllMocks`) also clears `mockResolvedValue`
    // and `mockResolvedValueOnce` queues, preventing a prior test's
    // permanent return value (e.g. the upstream-error test's "boom"
    // stream) from leaking into a later test's third+ call.
    mocks.interactionsCreateSpy.mockReset()
    mocks.constructorSpy.mockReset()
  })

  it('translates a basic text stream into AG-UI chunks and surfaces the interaction id', async () => {
    mocks.interactionsCreateSpy.mockResolvedValue(
      mkStream([
        {
          event_type: 'interaction.created',
          interaction: { id: 'int_1', status: 'in_progress' },
        },
        {
          event_type: 'step.start',
          index: 0,
          step: { type: 'model_output' },
        },
        {
          event_type: 'step.delta',
          index: 0,
          delta: { type: 'text', text: 'Hello' },
        },
        {
          event_type: 'step.delta',
          index: 0,
          delta: { type: 'text', text: ', world!' },
        },
        { event_type: 'step.stop', index: 0 },
        {
          event_type: 'interaction.completed',
          interaction: {
            id: 'int_1',
            status: 'completed',
            usage: {
              total_input_tokens: 3,
              total_output_tokens: 2,
              total_tokens: 5,
            },
          },
        },
      ]),
    )

    const adapter = createAdapter()
    const chunks = await collectChunks(
      chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'hi' }],
      }),
    )

    const types = chunks.map((c) => c.type)
    expect(types).toContain('RUN_STARTED')
    expect(types).toContain('TEXT_MESSAGE_START')
    expect(types).toContain('TEXT_MESSAGE_CONTENT')
    expect(types).toContain('TEXT_MESSAGE_END')
    expect(types).toContain('RUN_FINISHED')

    const contents = chunks.filter(
      (c) => c.type === 'TEXT_MESSAGE_CONTENT',
    ) as any[]
    expect(contents.map((c) => c.delta).join('')).toBe('Hello, world!')

    const finished = chunks.find((c) => c.type === 'RUN_FINISHED') as any
    expect(finished.metadata.tanstack.finishReason).toBe('stop')
    expect(finished.usage).toEqual({
      promptTokens: 3,
      completionTokens: 2,
      totalTokens: 5,
    })

    const interactionCustom = chunks.find(
      (c) => c.type === 'CUSTOM' && (c as any).name === 'gemini.interactionId',
    ) as
      | (Extract<AdapterYieldChunk, { type: 'CUSTOM' }> &
          Extract<
            GeminiInteractionsCustomEvent,
            { name: 'gemini.interactionId' }
          >)
      | undefined
    expect(interactionCustom).toBeDefined()
    // Narrowing via the discriminated union exported from /experimental:
    const value:
      | GeminiInteractionsCustomEventValue<'gemini.interactionId'>
      | undefined = interactionCustom?.value
    expect(value).toEqual({ interactionId: 'int_1' })
  })

  it('threads runId, threadId, and parentRunId onto RUN_STARTED / RUN_FINISHED for AG-UI compliance', async () => {
    mocks.interactionsCreateSpy.mockResolvedValue(
      mkStream([
        {
          event_type: 'interaction.created',
          interaction: { id: 'int_3', status: 'in_progress' },
        },
        {
          event_type: 'interaction.completed',
          interaction: { id: 'int_3', status: 'completed' },
        },
      ]),
    )

    const adapter = createAdapter()
    const chunks = await collectChunks(
      chat({
        adapter,
        messages: [{ role: 'user', content: 'hi' }],
        runId: 'run_42',
        threadId: 'thread_7',
        parentRunId: 'run_parent',
      }),
    )

    const started = chunks.find((c) => c.type === 'RUN_STARTED') as any
    expect(started.runId).toBe('run_42')
    expect(started.threadId).toBe('thread_7')
    expect(started.parentRunId).toBe('run_parent')

    const finished = chunks.find((c) => c.type === 'RUN_FINISHED') as any
    expect(finished.runId).toBe('run_42')
    expect(finished.threadId).toBe('thread_7')
  })

  it('forwards previous_interaction_id on the outgoing request and sends only the latest user turn', async () => {
    mocks.interactionsCreateSpy.mockResolvedValue(
      mkStream([
        {
          event_type: 'interaction.created',
          interaction: { id: 'int_2', status: 'in_progress' },
        },
        {
          event_type: 'interaction.completed',
          interaction: { id: 'int_2', status: 'completed' },
        },
      ]),
    )

    const adapter = createAdapter()
    const providerOptions = {
      previous_interaction_id: 'int_1',
    } satisfies GeminiTextInteractionsProviderOptions

    await collectChunks(
      chat({
        threadId: 'thread-1',
        adapter,
        messages: [
          { role: 'user', content: 'Hi, my name is Amir.' },
          { role: 'assistant', content: 'Nice to meet you, Amir!' },
          { role: 'user', content: 'What is my name?' },
        ],
        modelOptions: providerOptions,
      }),
    )

    expect(mocks.interactionsCreateSpy).toHaveBeenCalledTimes(1)
    const [payload] = mocks.interactionsCreateSpy.mock.calls[0]!
    expect(payload.previous_interaction_id).toBe('int_1')
    expect(payload.model).toBe('gemini-2.5-flash')
    expect(payload.stream).toBe(true)
    // `input` is sent as `Array<Step>` — the live API expects a list
    // of Steps at the top level, not bare content blocks. See the
    // `InteractionsRequestInput` comment in the adapter for the
    // rejection mode if that envelope is missing.
    expect(payload.input).toEqual([
      {
        type: 'user_input',
        content: [{ type: 'text', text: 'What is my name?' }],
      },
    ])
  })

  it('reads sampling from modelOptions.generation_config into the request generation_config', async () => {
    mocks.interactionsCreateSpy.mockResolvedValue(
      mkStream([
        {
          event_type: 'interaction.created',
          interaction: { id: 'int_gen', status: 'in_progress' },
        },
        {
          event_type: 'interaction.completed',
          interaction: { id: 'int_gen', status: 'completed' },
        },
      ]),
    )

    const adapter = createAdapter()
    const providerOptions = {
      generation_config: {
        temperature: 0.6,
        top_p: 0.95,
        max_output_tokens: 512,
      },
    } satisfies GeminiTextInteractionsProviderOptions

    await collectChunks(
      chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'hi' }],
        modelOptions: providerOptions,
      }),
    )

    expect(mocks.interactionsCreateSpy).toHaveBeenCalledTimes(1)
    const [payload] = mocks.interactionsCreateSpy.mock.calls[0]!
    expect(payload.generation_config).toMatchObject({
      temperature: 0.6,
      top_p: 0.95,
      max_output_tokens: 512,
    })
  })

  it('sends the content of object-form system prompts as system_instruction', async () => {
    mocks.interactionsCreateSpy.mockResolvedValue(
      mkStream([
        {
          event_type: 'interaction.created',
          interaction: { id: 'int_sys', status: 'in_progress' },
        },
        {
          event_type: 'interaction.completed',
          interaction: { id: 'int_sys', status: 'completed' },
        },
      ]),
    )

    const adapter = createAdapter()
    await collectChunks(
      chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'hi' }],
        systemPrompts: ['Be concise.', { content: 'Answer in French.' }],
      }),
    )

    const [payload] = mocks.interactionsCreateSpy.mock.calls[0]!
    expect(payload.system_instruction).toBe('Be concise.\nAnswer in French.')
  })

  it('includes trailing tool result when chaining with previous_interaction_id', async () => {
    mocks.interactionsCreateSpy.mockResolvedValue(
      mkStream([
        {
          event_type: 'interaction.created',
          interaction: { id: 'int_followup', status: 'in_progress' },
        },
        {
          event_type: 'interaction.completed',
          interaction: { id: 'int_followup', status: 'completed' },
        },
      ]),
    )

    const adapter = createAdapter()
    await collectChunks(
      chat({
        threadId: 'thread-1',
        adapter,
        messages: [
          { role: 'user', content: 'Weather in Madrid?' },
          {
            role: 'assistant',
            content: '',
            toolCalls: [
              {
                id: 'call_1',
                type: 'function',
                function: {
                  name: 'lookup_weather',
                  arguments: '{"location":"Madrid"}',
                },
              },
            ],
          },
          {
            role: 'tool',
            toolCallId: 'call_1',
            content: '{"tempC":22}',
          },
        ],
        modelOptions: {
          previous_interaction_id: 'int_prev',
        } satisfies GeminiTextInteractionsProviderOptions,
      }),
    )

    const [payload] = mocks.interactionsCreateSpy.mock.calls[0]!
    expect(payload.previous_interaction_id).toBe('int_prev')
    // Tool result follow-ups are sent as Step[] with `function_result`
    // entries at the top level (NOT wrapped in `user_input` content).
    expect(payload.input).toEqual([
      {
        type: 'function_result',
        call_id: 'call_1',
        name: 'lookup_weather',
        result: '{"tempC":22}',
      },
    ])
  })

  it.each([undefined, false])(
    'replays history without an explicit id on a reused thread (store=%s)',
    async (store) => {
      mocks.interactionsCreateSpy.mockImplementation(() =>
        mkStream([
          {
            event_type: 'interaction.completed',
            interaction: { id: 'previous', status: 'completed' },
          },
        ]),
      )
      const adapter = createAdapter()
      const threadId = 'thread-1'
      await collectChunks(
        chat({
          adapter,
          threadId,
          messages: [{ role: 'user', content: 'Hello' }],
        }),
      )
      const chunks = await collectChunks(
        chat({
          threadId,
          adapter,
          modelOptions: { store },
          messages: [
            { role: 'user', content: 'Hello' },
            { role: 'assistant', content: 'Hi there' },
            { role: 'user', content: 'How are you?' },
          ],
        }),
      )
      expect(runErrorEvent(chunks)).toBeUndefined()
      const request = mocks.interactionsCreateSpy.mock.calls[1]![0]
      expect(request.previous_interaction_id).toBeUndefined()
      expect(request.input).toEqual([
        { type: 'user_input', content: [{ type: 'text', text: 'Hello' }] },
        { type: 'model_output', content: [{ type: 'text', text: 'Hi there' }] },
        {
          type: 'user_input',
          content: [{ type: 'text', text: 'How are you?' }],
        },
      ])
    },
  )

  it('replays history on a new user turn when a tool run left a captured id', async () => {
    mocks.interactionsCreateSpy
      .mockResolvedValueOnce(
        mkStream([
          {
            event_type: 'step.start',
            index: 0,
            step: {
              type: 'function_call',
              id: 'c1',
              name: 'lookup',
              arguments: {},
            },
          },
          { event_type: 'step.stop', index: 0 },
          {
            event_type: 'interaction.completed',
            interaction: { id: 'captured', status: 'requires_action' },
          },
        ]),
      )
      .mockResolvedValueOnce(
        mkStream([
          {
            event_type: 'interaction.completed',
            interaction: { id: 'next', status: 'completed' },
          },
        ]),
      )
    const adapter = createAdapter()
    const threadId = 'thread-1'
    // A tool with no `execute` ends the run after the call, so the id stays.
    await collectChunks(
      chat({
        adapter,
        threadId,
        messages: [{ role: 'user', content: 'Hello' }],
        tools: [{ name: 'lookup', description: 'Find an order' }],
      }),
    )
    await collectChunks(
      chat({
        adapter,
        threadId,
        messages: [
          { role: 'user', content: 'Hello' },
          { role: 'assistant', content: 'Hi there' },
          { role: 'user', content: 'How are you?' },
        ],
      }),
    )
    const request = mocks.interactionsCreateSpy.mock.calls[1]![0]
    expect(request.previous_interaction_id).toBeUndefined()
    expect(request.input.map((step: { type: string }) => step.type)).toEqual([
      'user_input',
      'model_output',
      'user_input',
    ])
  })

  it('binds consecutive thought signatures to their own reasoning messages', async () => {
    mocks.interactionsCreateSpy.mockResolvedValueOnce(
      mkStream([
        {
          event_type: 'step.start',
          index: 0,
          step: {
            type: 'thought',
            signature: 'first',
            summary: [{ type: 'text', text: 'summary' }],
          },
        },
        { event_type: 'step.stop', index: 0 },
        {
          event_type: 'step.delta',
          index: 1,
          delta: { type: 'thought_signature', signature: 'second' },
        },
        { event_type: 'step.stop', index: 1 },
        {
          event_type: 'interaction.completed',
          interaction: { id: 'done', status: 'completed' },
        },
      ]),
    )
    const chunks = await collectChunks(
      chat({
        threadId: 'signed',
        adapter: createAdapter(),
        messages: [{ role: 'user', content: 'Think' }],
        modelOptions: { store: false },
      }),
    )
    const starts = chunks.filter(
      (chunk) => chunk.type === 'REASONING_MESSAGE_START',
    )
    expect(starts).toHaveLength(2)
    expect(starts[0]!.messageId).not.toBe(starts[1]!.messageId)
    expect(
      chunks.filter((chunk) => chunk.type === 'REASONING_ENCRYPTED_VALUE'),
    ).toMatchObject([
      {
        subtype: 'message',
        entityId: starts[0]!.messageId,
        encryptedValue: 'first',
      },
      {
        subtype: 'message',
        entityId: starts[1]!.messageId,
        encryptedValue: 'second',
      },
    ])
  })

  it('sends a fresh single-text turn as a single user_input Step', async () => {
    mocks.interactionsCreateSpy.mockResolvedValue(
      mkStream([
        {
          event_type: 'interaction.created',
          interaction: { id: 'int_fresh', status: 'in_progress' },
        },
        {
          event_type: 'interaction.completed',
          interaction: { id: 'int_fresh', status: 'completed' },
        },
      ]),
    )

    const adapter = createAdapter()
    await collectChunks(
      chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Hello' }],
      }),
    )

    const [payload] = mocks.interactionsCreateSpy.mock.calls[0]!
    expect(payload.input).toEqual([
      { type: 'user_input', content: [{ type: 'text', text: 'Hello' }] },
    ])
    expect(payload.previous_interaction_id).toBeUndefined()
  })

  it('translates function_call deltas into TOOL_CALL_* events and marks tool_calls finish reason', async () => {
    mocks.interactionsCreateSpy.mockResolvedValue(
      mkStream([
        {
          event_type: 'interaction.created',
          interaction: { id: 'int_tool', status: 'in_progress' },
        },
        {
          event_type: 'step.start',
          index: 0,
          step: {
            type: 'function_call',
            id: 'call_1',
            name: 'lookup_weather',
            arguments: { location: 'Madrid' },
          },
        },
        { event_type: 'step.stop', index: 0 },
        {
          event_type: 'interaction.completed',
          interaction: { id: 'int_tool', status: 'completed' },
        },
      ]),
    )

    const weatherTool: Tool = {
      name: 'lookup_weather',
      description: 'Return the weather for a location',
    }

    const adapter = createAdapter()
    const chunks = await collectChunks(
      chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Weather in Madrid?' }],
        tools: [weatherTool],
      }),
    )

    const [payload] = mocks.interactionsCreateSpy.mock.calls[0]!
    expect(payload.tools).toEqual([
      expect.objectContaining({
        type: 'function',
        name: 'lookup_weather',
        description: 'Return the weather for a location',
      }),
    ])

    const startEvent = chunks.find((c) => c.type === 'TOOL_CALL_START') as any
    expect(startEvent).toBeDefined()
    expect(startEvent.toolCallId).toBe('call_1')
    expect(startEvent.toolCallName).toBe('lookup_weather')

    const argsEvent = chunks.find((c) => c.type === 'TOOL_CALL_ARGS') as any
    expect(argsEvent.delta).toBe('{"location":"Madrid"}')

    const endEvent = chunks.find((c) => c.type === 'TOOL_CALL_END') as any
    expect(endEvent.input).toEqual({ location: 'Madrid' })

    const finished = chunks.find((c) => c.type === 'RUN_FINISHED') as any
    expect(finished.metadata.tanstack.finishReason).toBe('tool_calls')
  })

  it('accumulates multi-fragment arguments_delta into the final tool input', async () => {
    // Streaming function calls deliver identity on step.start (with an empty
    // `{}` arguments placeholder) and the JSON arguments as a sequence of
    // individually-incomplete `arguments_delta` fragments.
    mocks.interactionsCreateSpy.mockResolvedValue(
      mkStream([
        {
          event_type: 'interaction.created',
          interaction: { id: 'int_frag', status: 'in_progress' },
        },
        {
          event_type: 'step.start',
          index: 0,
          step: {
            type: 'function_call',
            id: 'call_frag',
            name: 'lookup_weather',
            arguments: {},
          },
        },
        {
          event_type: 'step.delta',
          index: 0,
          delta: { type: 'arguments_delta', arguments: '{"location":' },
        },
        {
          event_type: 'step.delta',
          index: 0,
          delta: { type: 'arguments_delta', arguments: '"Berlin","unit":' },
        },
        {
          event_type: 'step.delta',
          index: 0,
          delta: { type: 'arguments_delta', arguments: '"celsius"}' },
        },
        { event_type: 'step.stop', index: 0 },
        {
          event_type: 'interaction.completed',
          interaction: { id: 'int_frag', status: 'completed' },
        },
      ]),
    )

    const adapter = createAdapter()
    const chunks = await collectChunks(
      chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Weather in Berlin?' }],
        tools: [{ name: 'lookup_weather', description: 'Return the weather' }],
      }),
    )

    const startEvent = chunks.find((c) => c.type === 'TOOL_CALL_START') as any
    expect(startEvent.toolCallId).toBe('call_frag')
    expect(startEvent.toolCallName).toBe('lookup_weather')

    // The last TOOL_CALL_ARGS event carries the fully-accumulated buffer.
    const argsEvents = chunks.filter(
      (c) => c.type === 'TOOL_CALL_ARGS',
    ) as Array<any>
    expect(argsEvents.length).toBeGreaterThan(1)
    expect(argsEvents.map((e) => e.delta).join('')).toBe(
      '{"location":"Berlin","unit":"celsius"}',
    )

    const endEvent = chunks.find((c) => c.type === 'TOOL_CALL_END') as any
    expect(endEvent.input).toEqual({ location: 'Berlin', unit: 'celsius' })
  })

  it('keeps truncated arguments raw on TOOL_CALL_END with no input', async () => {
    // A partial value can appear while the arguments stream. It is not the
    // final input: core reports the malformed raw arguments as a tool error.
    mocks.interactionsCreateSpy.mockResolvedValue(
      mkStream([
        {
          event_type: 'interaction.created',
          interaction: { id: 'int_trunc', status: 'in_progress' },
        },
        {
          event_type: 'step.start',
          index: 0,
          step: {
            type: 'function_call',
            id: 'call_trunc',
            name: 'lookup_weather',
            arguments: {},
          },
        },
        {
          event_type: 'step.delta',
          index: 0,
          // Complete `city` key, then a dangling `unit` key the stream never
          // finishes.
          delta: {
            type: 'arguments_delta',
            arguments: '{"city":"London","unit":',
          },
        },
        { event_type: 'step.stop', index: 0 },
        {
          event_type: 'interaction.completed',
          interaction: { id: 'int_trunc', status: 'completed' },
        },
      ]),
    )

    const chunks = await collectChunks(
      createAdapter().chatStream({
        threadId: 'thread-1',
        model: 'gemini-2.5-flash',
        logger: testLogger,
        messages: [{ role: 'user', content: 'Weather in London?' }],
        tools: [{ name: 'lookup_weather', description: 'Return the weather' }],
      }),
    )

    expect(chunks.find((c) => c.type === 'RUN_ERROR')).toBeUndefined()
    const endEvent = chunks.find((c) => c.type === 'TOOL_CALL_END')
    expect(endEvent).toMatchObject({ args: '{"city":"London","unit":' })
    expect(endEvent).not.toHaveProperty('input')
  })

  const rawArgumentCases: Array<{
    name: string
    deltas: Array<string | undefined>
    args: string
    input: Record<string, unknown>
  }> = [
    {
      name: 'the initial snapshot when no argument delta arrives',
      deltas: [],
      args: '{"initial":1}',
      input: { initial: 1 },
    },
    {
      name: 'the streamed text over the initial snapshot',
      deltas: ['{"n": ', '1.50}'],
      args: '{"n": 1.50}',
      input: { n: 1.5 },
    },
    {
      name: 'the initial snapshot when a delta has no arguments',
      deltas: [undefined],
      args: '{"initial":1}',
      input: { initial: 1 },
    },
  ]

  it.each(rawArgumentCases)(
    'sends $name as the raw TOOL_CALL_END args',
    async ({ deltas, args, input }) => {
      mocks.interactionsCreateSpy.mockResolvedValue(
        mkStream([
          {
            event_type: 'interaction.created',
            interaction: { id: 'int_raw', status: 'in_progress' },
          },
          {
            event_type: 'step.start',
            index: 0,
            step: {
              type: 'function_call',
              id: 'call_raw',
              name: 'inspect',
              arguments: { initial: 1 },
            },
          },
          ...deltas.map((fragment) => ({
            event_type: 'step.delta',
            index: 0,
            delta: {
              type: 'arguments_delta',
              ...(fragment !== undefined && { arguments: fragment }),
            },
          })),
          { event_type: 'step.stop', index: 0 },
          {
            event_type: 'interaction.completed',
            interaction: { id: 'int_raw', status: 'completed' },
          },
        ]),
      )

      const chunks = await collectChunks(
        createAdapter().chatStream({
          threadId: 'thread-1',
          model: 'gemini-2.5-flash',
          logger: testLogger,
          messages: [{ role: 'user', content: 'Go' }],
          tools: [{ name: 'inspect', description: 'Inspect' }],
        }),
      )

      expect(chunks.find((c) => c.type === 'TOOL_CALL_END')).toMatchObject({
        args,
        input,
      })
      // A client that only reads the deltas gets the same arguments.
      const streamed = chunks
        .filter((c) => c.type === 'TOOL_CALL_ARGS')
        .map((c) => ('delta' in c ? c.delta : ''))
        .join('')
      expect(streamed).toBe(args)
    },
  )

  it('translates thought_summary deltas into REASONING events', async () => {
    mocks.interactionsCreateSpy.mockResolvedValue(
      mkStream([
        {
          event_type: 'interaction.created',
          interaction: { id: 'int_think', status: 'in_progress' },
        },
        {
          event_type: 'step.start',
          index: 0,
          step: { type: 'thought', id: 'thought_1' },
        },
        {
          event_type: 'step.delta',
          index: 0,
          delta: {
            type: 'thought_summary',
            content: { text: 'First I consider the question. ' },
          },
        },
        {
          event_type: 'step.delta',
          index: 0,
          delta: {
            type: 'thought_summary',
            content: { text: 'Then I answer.' },
          },
        },
        { event_type: 'step.stop', index: 0 },
        {
          event_type: 'step.delta',
          index: 1,
          delta: { type: 'text', text: 'It is sunny.' },
        },
        {
          event_type: 'interaction.completed',
          interaction: { id: 'int_think', status: 'completed' },
        },
      ]),
    )

    const adapter = createAdapter()
    const chunks = await collectChunks(
      chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Think, then answer.' }],
      }),
    )

    expect(chunks.find((c) => c.type === 'REASONING_START')).toBeDefined()
    expect(
      chunks.find((c) => c.type === 'REASONING_MESSAGE_START'),
    ).toBeDefined()

    const reasoningDeltas = chunks.filter(
      (c) => c.type === 'REASONING_MESSAGE_CONTENT',
    ) as Array<any>
    expect(reasoningDeltas.map((c) => c.delta)).toEqual([
      'First I consider the question. ',
      'Then I answer.',
    ])

    // Reasoning is distinct from the final assistant text.
    const textContent = chunks.find(
      (c) => c.type === 'TEXT_MESSAGE_CONTENT',
    ) as any
    expect(textContent.delta).toBe('It is sunny.')

    const finished = chunks.find((c) => c.type === 'RUN_FINISHED') as any
    expect(finished.metadata.tanstack.finishReason).toBe('stop')
  })

  it('emits parentMessageId on tool-first tool calls matching the assistant message id', async () => {
    // The function_call content arrives before any text. parentMessageId must
    // bind the tool call to the same assistant message id the eventual
    // TEXT_MESSAGE_START uses so the message id stays stable mid-stream (#477).
    mocks.interactionsCreateSpy.mockResolvedValue(
      mkStream([
        {
          event_type: 'interaction.created',
          interaction: { id: 'int_tf', status: 'in_progress' },
        },
        {
          event_type: 'step.start',
          index: 0,
          step: {
            type: 'function_call',
            id: 'call_tf',
            name: 'lookup_weather',
            arguments: { location: 'Berlin' },
          },
        },
        { event_type: 'step.stop', index: 0 },
        {
          event_type: 'step.delta',
          index: 1,
          delta: { type: 'text', text: 'It is sunny.' },
        },
        {
          event_type: 'interaction.completed',
          interaction: { id: 'int_tf', status: 'completed' },
        },
      ]),
    )

    const weatherTool: Tool = {
      name: 'lookup_weather',
      description: 'Return the weather for a location',
    }

    const adapter = createAdapter()
    const chunks = await collectChunks(
      chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Weather in Berlin?' }],
        tools: [weatherTool],
      }),
    )

    const textStart = chunks.find((c) => c.type === 'TEXT_MESSAGE_START')
    const toolStart = chunks.find((c) => c.type === 'TOOL_CALL_START')

    expect(textStart?.type).toBe('TEXT_MESSAGE_START')
    expect(toolStart?.type).toBe('TOOL_CALL_START')
    if (
      textStart?.type === 'TEXT_MESSAGE_START' &&
      toolStart?.type === 'TOOL_CALL_START'
    ) {
      expect(toolStart.parentMessageId).toBe(textStart.messageId)
    }
  })

  it('serializes tool results as function_result content blocks', async () => {
    mocks.interactionsCreateSpy.mockResolvedValue(
      mkStream([
        {
          event_type: 'interaction.created',
          interaction: { id: 'int_followup', status: 'in_progress' },
        },
        {
          event_type: 'interaction.completed',
          interaction: { id: 'int_followup', status: 'completed' },
        },
      ]),
    )

    const adapter = createAdapter()
    await collectChunks(
      chat({
        threadId: 'thread-1',
        adapter,
        messages: [
          { role: 'user', content: 'Weather in Madrid?' },
          {
            role: 'assistant',
            content: '',
            toolCalls: [
              {
                id: 'call_1',
                type: 'function',
                function: {
                  name: 'lookup_weather',
                  arguments: '{"location":"Madrid"}',
                },
              },
            ],
          },
          {
            role: 'tool',
            toolCallId: 'call_1',
            content: '{"tempC":22}',
          },
        ],
        // Tool-result continuations require a prior interaction id; the
        // server already has the assistant turn, the client only re-sends
        // the function_result.
        modelOptions: {
          previous_interaction_id: 'int_prev',
        } satisfies GeminiTextInteractionsProviderOptions,
      }),
    )

    const [payload] = mocks.interactionsCreateSpy.mock.calls[0]!
    expect(payload.input).toContainEqual(
      expect.objectContaining({
        type: 'function_result',
        call_id: 'call_1',
        name: 'lookup_weather',
        result: '{"tempC":22}',
      }),
    )
  })

  it('rejects unsupported image mime types with a clear error', async () => {
    mocks.interactionsCreateSpy.mockResolvedValue(mkStream([]))
    const adapter = createAdapter()

    const chunks = await collectChunks(
      chat({
        threadId: 'thread-1',
        adapter,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'image',
                source: {
                  type: 'data',
                  value: 'base64-data',
                  mimeType: 'image/bmp',
                },
              },
            ],
          },
        ],
      }),
    )

    const err = chunks.find((c) => c.type === 'RUN_ERROR') as any
    expect(err).toBeDefined()
    expect(err.message).toMatch(/image\/bmp/)
    expect(err.message).toMatch(/image\/png/)
  })

  it('sends built-in google_search, code_execution, url_context tools with snake_case shape', async () => {
    mocks.interactionsCreateSpy.mockResolvedValue(
      mkStream([
        {
          event_type: 'interaction.created',
          interaction: { id: 'int_builtins', status: 'in_progress' },
        },
        {
          event_type: 'interaction.completed',
          interaction: { id: 'int_builtins', status: 'completed' },
        },
      ]),
    )

    const adapter = createAdapter()
    await collectChunks(
      chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'What happened yesterday?' }],
        tools: [
          googleSearchTool({ searchTypes: { webSearch: {} } }),
          codeExecutionTool(),
          urlContextTool(),
        ],
      }),
    )

    const [payload] = mocks.interactionsCreateSpy.mock.calls[0]!
    expect(payload.tools).toEqual([
      { type: 'google_search', search_types: ['web_search'] },
      { type: 'code_execution' },
      { type: 'url_context' },
    ])
  })

  it('keeps provider-reserved names as ordinary function tools without a factory marker', async () => {
    mocks.interactionsCreateSpy.mockResolvedValue(
      mkStream([
        {
          event_type: 'interaction.created',
          interaction: { id: 'int_custom_names', status: 'in_progress' },
        },
        {
          event_type: 'interaction.completed',
          interaction: { id: 'int_custom_names', status: 'completed' },
        },
      ]),
    )

    const tools = [
      'code_execution',
      'computer_use',
      'file_search',
      'google_maps',
      'google_search',
      'google_search_retrieval',
      'mcp_server',
      'url_context',
    ].map((name) => ({
      name,
      description: 'Run an application function',
    })) satisfies Array<Tool>

    await collectChunks(
      chat({
        threadId: 'thread-1',
        adapter: createAdapter(),
        messages: [{ role: 'user', content: 'Use an application function.' }],
        tools,
      }),
    )

    const [payload] = mocks.interactionsCreateSpy.mock.calls[0]!
    expect(payload.tools).toHaveLength(tools.length)
    expect(payload.tools).toEqual(
      tools.map((tool) =>
        expect.objectContaining({ type: 'function', name: tool.name }),
      ),
    )
  })

  it('translates file_search metadata fields into snake_case', async () => {
    mocks.interactionsCreateSpy.mockResolvedValue(
      mkStream([
        {
          event_type: 'interaction.created',
          interaction: { id: 'int_fs', status: 'in_progress' },
        },
        {
          event_type: 'interaction.completed',
          interaction: { id: 'int_fs', status: 'completed' },
        },
      ]),
    )

    const adapter = createAdapter()
    await collectChunks(
      chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Find it.' }],
        tools: [
          fileSearchTool({
            fileSearchStoreNames: ['fileSearchStores/my-store'],
            topK: 5,
            metadataFilter: 'kind="faq"',
          }),
        ],
      }),
    )

    const [payload] = mocks.interactionsCreateSpy.mock.calls[0]!
    expect(payload.tools).toEqual([
      {
        type: 'file_search',
        file_search_store_names: ['fileSearchStores/my-store'],
        top_k: 5,
        metadata_filter: 'kind="faq"',
      },
    ])
  })

  it('strips empty `required: []` arrays from tool parameter schemas', async () => {
    // The live Interactions API rejects tool parameter schemas that
    // contain an empty `required` array with the misleading top-level
    // error "value at top-level must be a list". The adapter must strip
    // those instances before sending.
    mocks.interactionsCreateSpy.mockResolvedValue(
      mkStream([
        {
          event_type: 'interaction.created',
          interaction: { id: 'int_strip', status: 'in_progress' },
        },
        {
          event_type: 'interaction.completed',
          interaction: { id: 'int_strip', status: 'completed' },
        },
      ]),
    )

    const adapter = createAdapter()
    await collectChunks(
      chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Hi' }],
        tools: [
          {
            name: 'noArgs',
            description: 'A tool with no parameters',
            // Mirrors what zod-to-json-schema emits for `z.object({})`:
            // `properties: {}` and `required: []`. The `required: []`
            // is the poison.
            inputSchema: { type: 'object', properties: {}, required: [] },
          },
          {
            name: 'withRequired',
            description: 'A tool with one required param',
            inputSchema: {
              type: 'object',
              properties: { city: { type: 'string' } },
              required: ['city'],
            },
          },
        ] as Array<Tool>,
      }),
    )

    const [payload] = mocks.interactionsCreateSpy.mock.calls[0]!
    expect(payload.tools).toEqual([
      {
        type: 'function',
        name: 'noArgs',
        description: 'A tool with no parameters',
        // `required: []` stripped; `properties: {}` preserved.
        parameters: { type: 'object', properties: {} },
      },
      {
        type: 'function',
        name: 'withRequired',
        description: 'A tool with one required param',
        // Non-empty `required` is passed through unchanged.
        parameters: {
          type: 'object',
          properties: { city: { type: 'string' } },
          required: ['city'],
        },
      },
    ])
  })

  it('keeps a tool parameter named __proto__', async () => {
    mocks.interactionsCreateSpy.mockResolvedValue(
      mkStream([
        {
          event_type: 'interaction.created',
          interaction: { id: 'int_proto', status: 'in_progress' },
        },
        {
          event_type: 'interaction.completed',
          interaction: { id: 'int_proto', status: 'completed' },
        },
      ]),
    )

    const adapter = createAdapter()
    await collectChunks(
      chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Hi' }],
        tools: [
          {
            name: 'inspect',
            description: 'Inspect',
            inputSchema: JSON.parse(
              '{"type":"object","properties":{"__proto__":{"type":"string"}},"required":["__proto__"]}',
            ),
          },
        ],
      }),
    )

    const [payload] = mocks.interactionsCreateSpy.mock.calls[0]!
    expect(JSON.stringify(payload.tools[0].parameters)).toBe(
      '{"type":"object","properties":{"__proto__":{"type":"string"}},"required":["__proto__"]}',
    )
  })

  it('surfaces built-in tool deltas as gemini.* CUSTOM events and keeps finish reason "stop"', async () => {
    mocks.interactionsCreateSpy.mockResolvedValue(
      mkStream([
        {
          event_type: 'interaction.created',
          interaction: { id: 'int_search', status: 'in_progress' },
        },
        {
          event_type: 'step.start',
          index: 0,
          step: {
            type: 'google_search_call',
            id: 'call_gs_1',
            arguments: { queries: ['weather madrid'] },
          },
        },
        { event_type: 'step.stop', index: 0 },
        {
          event_type: 'step.start',
          index: 1,
          step: {
            type: 'google_search_result',
            call_id: 'call_gs_1',
            result: [{ search_suggestions: '<div>Madrid weather</div>' }],
          },
        },
        { event_type: 'step.stop', index: 1 },
        {
          event_type: 'step.start',
          index: 2,
          step: { type: 'model_output' },
        },
        {
          event_type: 'step.delta',
          index: 2,
          delta: { type: 'text', text: 'It is sunny.' },
        },
        { event_type: 'step.stop', index: 2 },
        {
          event_type: 'interaction.completed',
          interaction: { id: 'int_search', status: 'completed' },
        },
      ]),
    )

    const adapter = createAdapter()
    const chunks = await collectChunks(
      chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Weather in Madrid?' }],
        tools: [googleSearchTool()],
      }),
    )

    const callChunk = chunks.find(
      (c) =>
        c.type === 'CUSTOM' && (c as any).name === 'gemini.googleSearchCall',
    ) as any
    expect(callChunk).toBeDefined()
    expect(callChunk.value.id).toBe('call_gs_1')
    expect(callChunk.value.arguments).toEqual({ queries: ['weather madrid'] })

    const resultChunk = chunks.find(
      (c) =>
        c.type === 'CUSTOM' && (c as any).name === 'gemini.googleSearchResult',
    ) as any
    expect(resultChunk).toBeDefined()
    expect(resultChunk.value.call_id).toBe('call_gs_1')

    const finished = chunks.find((c) => c.type === 'RUN_FINISHED') as any
    expect(finished.metadata.tanstack.finishReason).toBe('stop')
  })

  it('rejects google_search_retrieval with a clear error', async () => {
    mocks.interactionsCreateSpy.mockResolvedValue(mkStream([]))
    const adapter = createAdapter()

    const chunks = await collectChunks(
      chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Search' }],
        // Retrieval is rejected at the capability union; the test still
        // asserts the runtime error from convertToolsToInteractionsFormat.
        // @ts-expect-error google_search_retrieval is not an Interactions tool
        tools: [googleSearchRetrievalTool()],
      }),
    )

    const err = chunks.find((c) => c.type === 'RUN_ERROR') as any
    expect(err).toBeDefined()
    expect(err.message).toMatch(/google_search_retrieval/)
    expect(err.message).toMatch(/Interactions API/)
    expect(err.message).toMatch(/google_search/)
  })

  it('rejects google_maps with a clear error', async () => {
    mocks.interactionsCreateSpy.mockResolvedValue(mkStream([]))
    const adapter = createAdapter()

    const chunks = await collectChunks(
      chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Directions' }],
        tools: [googleMapsTool()],
      }),
    )

    const err = chunks.find((c) => c.type === 'RUN_ERROR') as any
    expect(err).toBeDefined()
    expect(err.message).toMatch(/google_maps/)
    expect(err.message).toMatch(/Interactions API/)
  })

  it('emits RUN_ERROR on an upstream error event', async () => {
    mocks.interactionsCreateSpy.mockResolvedValue(
      mkStream([
        {
          event_type: 'interaction.created',
          interaction: { id: 'int_err', status: 'in_progress' },
        },
        {
          event_type: 'error',
          error: { code: 500, message: 'boom' },
        },
      ]),
    )

    const adapter = createAdapter()
    const chunks = await collectChunks(
      chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'hi' }],
      }),
    )

    const err = chunks.find((c) => c.type === 'RUN_ERROR') as any
    expect(err).toBeDefined()
    expect(err.message).toBe('boom')
    expect(err.code).toBe('500')
  })

  it('keeps the HTTP status of a failed request on RUN_ERROR', async () => {
    mocks.interactionsCreateSpy.mockRejectedValueOnce(rateLimitError())

    const chunks = await collectChunks(
      createAdapter().chatStream({
        threadId: 'thread-1',
        model: 'gemini-2.5-flash',
        messages: [{ role: 'user', content: 'hi' }],
        logger: testLogger,
      }),
    )

    const runError = runErrorEvent(chunks)
    expect(runError).toMatchObject({
      message: '429 Resource has been exhausted',
      status: 429,
    })
    expect(runError).not.toHaveProperty('errorType')
    expect(runError).not.toHaveProperty('requestId')
  })

  it('keeps the HTTP status of a failed structured stream request', async () => {
    mocks.interactionsCreateSpy.mockRejectedValueOnce(rateLimitError())

    const events = await collectChunks(
      createAdapter().structuredOutputStream({
        chatOptions: {
          threadId: 'thread-1',
          model: 'gemini-2.5-flash',
          messages: [{ role: 'user', content: 'Give JSON' }],
          logger: testLogger,
        },
        outputSchema: fooJsonSchema,
      }),
    )

    expect(runErrorEvent(events)).toMatchObject({
      code: 'provider-error',
      status: 429,
    })
  })

  it('structuredOutput parses JSON text from interaction.outputs', async () => {
    // Exercise the non-streaming adapter method directly; `chat()` prefers
    // structuredOutputStream when the adapter provides native streaming.
    mocks.interactionsCreateSpy.mockResolvedValueOnce({
      id: 'int_structured',
      status: 'completed',
      steps: [
        {
          type: 'model_output',
          content: [{ type: 'text', text: '{"foo":"bar"}' }],
        },
      ],
    })

    const adapter = createAdapter()
    const result = await adapter.structuredOutput({
      chatOptions: {
        threadId: 'thread-1',
        model: 'gemini-2.5-flash',
        messages: [{ role: 'user', content: 'Give JSON' }],
        logger: testLogger,
      },
      outputSchema: fooJsonSchema,
    })

    expect(result.data).toEqual({ foo: 'bar' })

    expect(mocks.interactionsCreateSpy).toHaveBeenCalledTimes(1)
    const structuredPayload = mocks.interactionsCreateSpy.mock.calls[0]![0]
    // SDK 2.x: `response_mime_type` was removed; mime + schema now live
    // inside `response_format`.
    expect(structuredPayload.response_format).toMatchObject({
      type: 'text',
      mime_type: 'application/json',
    })
    expect(structuredPayload.stream).toBeUndefined()
  })

  it('streams structured output natively and preserves terminal event ordering', async () => {
    mocks.interactionsCreateSpy.mockResolvedValue(
      mkStream(structuredJsonStreamEvents),
    )

    const adapter = createAdapter()
    const events = await collectChunks(
      adapter.structuredOutputStream({
        chatOptions: {
          threadId: 'thread-1',
          model: 'gemini-2.5-flash',
          messages: [{ role: 'user', content: 'Give JSON' }],
          logger: testLogger,
        },
        outputSchema: fooJsonSchema,
      }),
    )

    const payload = mocks.interactionsCreateSpy.mock.calls[0]![0]
    expect(payload.stream).toBe(true)
    expect(payload.response_format).toMatchObject({
      type: 'text',
      mime_type: 'application/json',
      schema: expect.objectContaining({ type: 'object' }),
    })
    expect(
      events.filter((event) => event.type === 'TEXT_MESSAGE_CONTENT'),
    ).toHaveLength(2)
    const interactionIdIndex = events.findIndex(
      (event) =>
        event.type === EventType.CUSTOM &&
        event.name === 'gemini.interactionId',
    )
    const completeIndex = events.findIndex(
      (event) =>
        event.type === EventType.CUSTOM &&
        event.name === 'structured-output.complete',
    )
    const finishedIndex = events.findIndex(
      (event) => event.type === EventType.RUN_FINISHED,
    )
    expect(interactionIdIndex).toBeLessThan(completeIndex)
    expect(completeIndex).toBeLessThan(finishedIndex)
    const complete = structuredCompleteEvent(events)
    expect(complete?.type).toBe(EventType.CUSTOM)
    if (complete?.type === EventType.CUSTOM) {
      expect(complete.value).toEqual({
        object: { foo: 'bar' },
        raw: '{"foo":"bar"}',
      })
    }
  })

  it('forwards chatOptions.request.signal to interactions.create', async () => {
    mocks.interactionsCreateSpy.mockResolvedValue(
      mkStream(structuredJsonStreamEvents),
    )
    const abortController = new AbortController()

    await collectChunks(
      createAdapter().structuredOutputStream({
        chatOptions: {
          threadId: 'thread-1',
          model: 'gemini-2.5-flash',
          messages: [{ role: 'user', content: 'Give JSON' }],
          logger: testLogger,
          request: { signal: abortController.signal },
        },
        outputSchema: fooJsonSchema,
      }),
    )

    expect(mocks.interactionsCreateSpy.mock.calls[0]![1]).toEqual({
      signal: abortController.signal,
    })
  })

  it('falls back to abortController.signal when request.signal is absent', async () => {
    mocks.interactionsCreateSpy.mockResolvedValue(
      mkStream(structuredJsonStreamEvents),
    )
    const abortController = new AbortController()

    await collectChunks(
      createAdapter().structuredOutputStream({
        chatOptions: {
          threadId: 'thread-1',
          model: 'gemini-2.5-flash',
          messages: [{ role: 'user', content: 'Give JSON' }],
          logger: testLogger,
          abortController,
        },
        outputSchema: fooJsonSchema,
      }),
    )

    expect(mocks.interactionsCreateSpy.mock.calls[0]![1]).toEqual({
      signal: abortController.signal,
    })
  })

  it('chat({ outputSchema, stream: true }) streams native JSON deltas', async () => {
    mocks.interactionsCreateSpy.mockResolvedValue(
      mkStream(structuredJsonStreamEvents),
    )

    const events = await collectChunks(
      chat({
        threadId: 'thread-1',
        adapter: createAdapter(),
        messages: [{ role: 'user', content: 'Give JSON' }],
        outputSchema: z.object({ foo: z.string() }),
        stream: true,
      }),
    )

    expect(
      events.filter((event) => event.type === 'TEXT_MESSAGE_CONTENT').length,
    ).toBeGreaterThanOrEqual(2)
    expect(structuredCompleteEvent(events)).toBeDefined()
  })

  it('emits empty-response when the structured stream has no text', async () => {
    mocks.interactionsCreateSpy.mockResolvedValue(
      mkStream([
        {
          event_type: 'interaction.created',
          interaction: { id: 'int_empty', status: 'in_progress' },
        },
        {
          event_type: 'interaction.completed',
          interaction: { id: 'int_empty', status: 'completed' },
        },
      ]),
    )

    const events = await collectChunks(
      createAdapter().structuredOutputStream({
        chatOptions: {
          threadId: 'thread-1',
          model: 'gemini-2.5-flash',
          messages: [{ role: 'user', content: 'Give JSON' }],
          logger: testLogger,
        },
        outputSchema: fooJsonSchema,
      }),
    )

    const runError = runErrorEvent(events)
    expect(runError?.type).toBe(EventType.RUN_ERROR)
    if (runError?.type === EventType.RUN_ERROR) {
      expect(runError.code).toBe('empty-response')
    }
    expect(structuredCompleteEvent(events)).toBeUndefined()
  })

  it('emits parse-error with a JSON snippet when the stream is not JSON', async () => {
    mocks.interactionsCreateSpy.mockResolvedValue(
      mkStream([
        {
          event_type: 'interaction.created',
          interaction: { id: 'int_parse', status: 'in_progress' },
        },
        {
          event_type: 'step.delta',
          index: 0,
          delta: { type: 'text', text: '{not valid json' },
        },
        { event_type: 'step.stop', index: 0 },
        {
          event_type: 'interaction.completed',
          interaction: { id: 'int_parse', status: 'completed' },
        },
      ]),
    )

    const events = await collectChunks(
      createAdapter().structuredOutputStream({
        chatOptions: {
          threadId: 'thread-1',
          model: 'gemini-2.5-flash',
          messages: [{ role: 'user', content: 'Give JSON' }],
          logger: testLogger,
        },
        outputSchema: fooJsonSchema,
      }),
    )

    const runError = runErrorEvent(events)
    expect(runError?.type).toBe(EventType.RUN_ERROR)
    if (runError?.type === EventType.RUN_ERROR) {
      expect(runError.code).toBe('parse-error')
      expect(runError.message).toContain('{not valid json')
    }
    expect(structuredCompleteEvent(events)).toBeUndefined()
  })

  it('emits truncated-stream when the Interactions stream has no terminal event', async () => {
    mocks.interactionsCreateSpy.mockResolvedValue(
      mkStream([
        {
          event_type: 'interaction.created',
          interaction: { id: 'int_trunc', status: 'in_progress' },
        },
        {
          event_type: 'step.delta',
          index: 0,
          delta: { type: 'text', text: '{"foo":' },
        },
      ]),
    )

    const events = await collectChunks(
      createAdapter().structuredOutputStream({
        chatOptions: {
          threadId: 'thread-1',
          model: 'gemini-2.5-flash',
          messages: [{ role: 'user', content: 'Give JSON' }],
          logger: testLogger,
        },
        outputSchema: fooJsonSchema,
      }),
    )

    const runError = runErrorEvent(events)
    expect(runError?.type).toBe(EventType.RUN_ERROR)
    if (runError?.type === EventType.RUN_ERROR) {
      expect(runError.code).toBe('truncated-stream')
    }
    expect(structuredCompleteEvent(events)).toBeUndefined()
  })

  // ===========================
  // interactionId map lifecycle
  // ===========================
  //
  // The adapter keeps a `Map<threadId, interactionId>` so multi-iteration
  // agent loops within one chatStream invocation, and the agentic-structured
  // composition (chatStream → structuredOutput), can chain via the
  // server-assigned id without the caller threading it. The tests below
  // pin the eviction policy: stale entries on the same threadId have
  // bitten this adapter before (see recent fixes to abandonment and the
  // tool_calls boundary in the commit log). Each test makes a second
  // `chat()` call on the same threadId and asserts the second outgoing
  // payload's `previous_interaction_id` — the only externally observable
  // signal of the Map's state.

  it('preserves the captured interactionId across iterations after RUN_FINISHED(tool_calls)', async () => {
    // First call: ends with tool_calls. Map MUST retain the id so the
    // next iteration on the same threadId can chain.
    mocks.interactionsCreateSpy.mockResolvedValueOnce(
      mkStream([
        {
          event_type: 'interaction.created',
          interaction: { id: 'int_tool_chain', status: 'in_progress' },
        },
        {
          event_type: 'step.start',
          index: 0,
          step: {
            type: 'function_call',
            id: 'call_x',
            name: 'lookup',
            arguments: { q: 'madrid' },
          },
        },
        { event_type: 'step.stop', index: 0 },
        {
          event_type: 'interaction.completed',
          interaction: {
            id: 'int_tool_chain',
            status: 'requires_action',
          },
        },
      ]),
    )
    // Second call: same threadId, no caller-provided previous_interaction_id.
    // Must carry the id from the first call.
    mocks.interactionsCreateSpy.mockResolvedValueOnce(
      mkStream([
        {
          event_type: 'interaction.created',
          interaction: { id: 'int_after_tool', status: 'in_progress' },
        },
        {
          event_type: 'interaction.completed',
          interaction: { id: 'int_after_tool', status: 'completed' },
        },
      ]),
    )

    const adapter = createAdapter()
    await collectChunks(
      chat({
        adapter,
        threadId: 'thread_chain',
        messages: [{ role: 'user', content: 'Weather?' }],
        tools: [{ name: 'lookup', description: 'lookup' }],
      }),
    )
    await collectChunks(
      chat({
        adapter,
        threadId: 'thread_chain',
        messages: [
          { role: 'user', content: 'Weather?' },
          {
            role: 'assistant',
            content: '',
            toolCalls: [
              {
                id: 'call_x',
                type: 'function',
                function: { name: 'lookup', arguments: '{"q":"madrid"}' },
              },
            ],
          },
          { role: 'tool', toolCallId: 'call_x', content: '{"tempC":22}' },
        ],
      }),
    )

    const secondPayload = mocks.interactionsCreateSpy.mock.calls[1]![0]
    expect(secondPayload.previous_interaction_id).toBe('int_tool_chain')
  })

  describe('a run that starts from a caller-provided previous_interaction_id', () => {
    const lookup: Tool = {
      name: 'lookup',
      description: 'lookup',
      execute: () => 'Sunny',
    }
    const mockCall = (id: string, callId: string) =>
      mocks.interactionsCreateSpy.mockResolvedValueOnce(
        mkStream([
          {
            event_type: 'interaction.created',
            interaction: { id, status: 'in_progress' },
          },
          {
            event_type: 'step.start',
            index: 0,
            step: {
              type: 'function_call',
              id: callId,
              name: 'lookup',
              arguments: {},
            },
          },
          { event_type: 'step.stop', index: 0 },
          {
            event_type: 'interaction.completed',
            interaction: { id, status: 'requires_action' },
          },
        ]),
      )
    const mockAnswer = () =>
      mocks.interactionsCreateSpy.mockResolvedValueOnce(
        mkStream(structuredJsonStreamEvents),
      )
    const parents = () =>
      mocks.interactionsCreateSpy.mock.calls.map(
        ([payload]) => payload.previous_interaction_id,
      )

    it('sends each tool result to the interaction that made the call', async () => {
      mockCall('int_a', 'call_a')
      mockCall('int_b', 'call_b')
      mockAnswer()
      mockAnswer()

      const adapter = createAdapter()
      const ask = () =>
        collectChunks(
          chat({
            adapter,
            threadId: 'thread_provided',
            messages: [{ role: 'user', content: 'Weather?' }],
            modelOptions: { previous_interaction_id: 'int_start' },
            tools: [lookup],
          }),
        )
      await ask()
      expect(parents()).toEqual(['int_start', 'int_a', 'int_b'])

      // A new user turn from the same id still starts at that id.
      await ask()
      expect(parents()[3]).toBe('int_start')
    })

    it('does so for the structured-output request after the tool loop', async () => {
      mockCall('int_a', 'call_a')
      mockAnswer()
      mockAnswer()

      await collectChunks(
        chat({
          adapter: createAdapter(),
          threadId: 'thread_provided_structured',
          messages: [{ role: 'user', content: 'Weather?' }],
          modelOptions: { previous_interaction_id: 'int_start' },
          tools: [lookup],
          outputSchema: fooJsonSchema,
          stream: true,
        }),
      )
      expect(parents()).toEqual(['int_start', 'int_a', 'int_a'])
    })

    it('does so for structuredOutput without streaming', async () => {
      mockCall('int_a', 'call_a')
      mocks.interactionsCreateSpy.mockResolvedValueOnce({
        id: 'int_b',
        status: 'completed',
        steps: [
          {
            type: 'model_output',
            content: [{ type: 'text', text: '{"foo":"bar"}' }],
          },
        ],
      })

      // `chat()` uses structuredOutputStream here, so call the method directly.
      const adapter = createAdapter()
      const user = { role: 'user' as const, content: 'Weather?' }
      const chatOptions = {
        threadId: 'thread_provided_structured_unary',
        modelOptions: { previous_interaction_id: 'int_start' },
      }
      await collectChunks(
        chat({
          ...chatOptions,
          adapter,
          messages: [user],
          tools: [{ name: 'lookup', description: 'lookup' }],
        }),
      )
      await adapter.structuredOutput({
        chatOptions: {
          ...chatOptions,
          model: 'gemini-2.5-flash',
          logger: testLogger,
          messages: [
            user,
            {
              role: 'assistant',
              content: '',
              toolCalls: [
                {
                  id: 'call_a',
                  type: 'function',
                  function: { name: 'lookup', arguments: '{}' },
                },
              ],
            },
            { role: 'tool', toolCallId: 'call_a', content: 'Sunny' },
          ],
        },
        outputSchema: fooJsonSchema,
      })
      expect(parents()).toEqual(['int_start', 'int_a'])
    })

    it('does so again when the tool result request fails and is sent again', async () => {
      mockCall('int_a', 'call_a')
      mocks.interactionsCreateSpy.mockRejectedValueOnce(rateLimitError())
      mockAnswer()

      const adapter = createAdapter()
      const send = (messages: Array<ModelMessage>) =>
        collectChunks(
          chat({
            adapter,
            threadId: 'thread_provided_retry',
            messages,
            modelOptions: { previous_interaction_id: 'int_start' },
            tools: [lookup],
          }),
        )
      const question: ModelMessage = { role: 'user', content: 'Weather?' }
      await send([question])
      await send([
        question,
        {
          role: 'assistant',
          content: '',
          toolCalls: [
            {
              id: 'call_a',
              type: 'function',
              function: { name: 'lookup', arguments: '{}' },
            },
          ],
        },
        { role: 'tool', toolCallId: 'call_a', content: 'Sunny' },
      ])
      expect(parents()).toEqual(['int_start', 'int_a', 'int_a'])
    })

    it.each([
      {
        label: 'moves on to another id',
        recordedCallId: 'call_a',
        followUpParent: 'int_other',
      },
      {
        label: 'sends a result for an unrelated call id',
        recordedCallId: 'unrelated_call',
        followUpParent: 'int_start',
      },
    ])(
      'keeps the id of the caller when the caller $label',
      async ({ recordedCallId, followUpParent }) => {
        mockCall('int_a', recordedCallId)
        mockAnswer()

        const adapter = createAdapter()
        const user = { role: 'user' as const, content: 'Weather?' }
        const tools: Array<Tool> = [{ name: 'lookup', description: 'lookup' }]
        await collectChunks(
          chat({
            adapter,
            threadId: 'thread_provided_moved',
            messages: [user],
            modelOptions: { previous_interaction_id: 'int_start' },
            tools,
          }),
        )
        await collectChunks(
          chat({
            adapter,
            threadId: 'thread_provided_moved',
            messages: [
              user,
              {
                role: 'assistant',
                content: '',
                toolCalls: [
                  {
                    id: 'call_a',
                    type: 'function',
                    function: { name: 'lookup', arguments: '{}' },
                  },
                ],
              },
              { role: 'tool', toolCallId: 'call_a', content: 'Sunny' },
            ],
            modelOptions: { previous_interaction_id: followUpParent },
            tools,
          }),
        )
        expect(parents()).toEqual(['int_start', followUpParent])
      },
    )
  })

  it('evicts the captured interactionId after a terminal RUN_FINISHED(stop)', async () => {
    mocks.interactionsCreateSpy.mockResolvedValueOnce(
      mkStream([
        {
          event_type: 'interaction.created',
          interaction: { id: 'int_done', status: 'in_progress' },
        },
        {
          event_type: 'step.start',
          index: 0,
          step: { type: 'model_output' },
        },
        {
          event_type: 'step.delta',
          index: 0,
          delta: { type: 'text', text: 'done' },
        },
        { event_type: 'step.stop', index: 0 },
        {
          event_type: 'interaction.completed',
          interaction: { id: 'int_done', status: 'completed' },
        },
      ]),
    )
    mocks.interactionsCreateSpy.mockResolvedValueOnce(
      mkStream([
        {
          event_type: 'interaction.created',
          interaction: { id: 'int_fresh', status: 'in_progress' },
        },
        {
          event_type: 'interaction.completed',
          interaction: { id: 'int_fresh', status: 'completed' },
        },
      ]),
    )

    const adapter = createAdapter()
    await collectChunks(
      chat({
        adapter,
        threadId: 'thread_stop',
        messages: [{ role: 'user', content: 'Hello' }],
      }),
    )
    await collectChunks(
      chat({
        adapter,
        threadId: 'thread_stop',
        messages: [{ role: 'user', content: 'Hello again' }],
      }),
    )

    const secondPayload = mocks.interactionsCreateSpy.mock.calls[1]![0]
    expect(secondPayload.previous_interaction_id).toBeUndefined()
  })

  it('evicts the captured interactionId after RUN_ERROR from an upstream error event', async () => {
    mocks.interactionsCreateSpy.mockResolvedValueOnce(
      mkStream([
        {
          event_type: 'interaction.created',
          interaction: { id: 'int_err', status: 'in_progress' },
        },
        { event_type: 'error', error: { code: 500, message: 'boom' } },
      ]),
    )
    mocks.interactionsCreateSpy.mockResolvedValueOnce(
      mkStream([
        {
          event_type: 'interaction.created',
          interaction: { id: 'int_recovery', status: 'in_progress' },
        },
        {
          event_type: 'interaction.completed',
          interaction: { id: 'int_recovery', status: 'completed' },
        },
      ]),
    )

    const adapter = createAdapter()
    await collectChunks(
      chat({
        adapter,
        threadId: 'thread_err',
        messages: [{ role: 'user', content: 'Hi' }],
      }),
    )
    await collectChunks(
      chat({
        adapter,
        threadId: 'thread_err',
        messages: [{ role: 'user', content: 'Try again' }],
      }),
    )

    const secondPayload = mocks.interactionsCreateSpy.mock.calls[1]![0]
    expect(secondPayload.previous_interaction_id).toBeUndefined()
  })

  it('evicts on truncation (SDK stream ends without interaction.complete or error) and seals open AG-UI state', async () => {
    // Mid-stream text + function_call deltas, then the SDK stream just
    // ends with no terminal event. The truncation fallback in chatStream
    // must yield a synthetic RUN_ERROR AND closeOpenState must seal the
    // open TEXT_MESSAGE_START / TOOL_CALL_START so downstream consumers
    // don't see orphaned `*_START` events without matching `*_END`.
    mocks.interactionsCreateSpy.mockResolvedValueOnce(
      mkStream([
        {
          event_type: 'interaction.created',
          interaction: { id: 'int_trunc', status: 'in_progress' },
        },
        {
          event_type: 'step.start',
          index: 0,
          step: { type: 'model_output' },
        },
        {
          event_type: 'step.delta',
          index: 0,
          delta: { type: 'text', text: 'partial' },
        },
        {
          event_type: 'step.start',
          index: 1,
          step: {
            type: 'function_call',
            id: 'call_trunc',
            name: 'lookup',
            arguments: { q: 'x' },
          },
        },
        // (no interaction.complete, no error — also no step.stop for index 1)
      ]),
    )
    mocks.interactionsCreateSpy.mockResolvedValueOnce(
      mkStream([
        {
          event_type: 'interaction.created',
          interaction: { id: 'int_after_trunc', status: 'in_progress' },
        },
        {
          event_type: 'interaction.completed',
          interaction: { id: 'int_after_trunc', status: 'completed' },
        },
      ]),
    )

    const adapter = createAdapter()
    const truncatedChunks = await collectChunks(
      chat({
        adapter,
        threadId: 'thread_trunc',
        messages: [{ role: 'user', content: 'Hi' }],
        tools: [{ name: 'lookup', description: 'lookup' }],
      }),
    )

    // Truncation surfaces as RUN_ERROR rather than silently leaving
    // downstream waiting on a RUN_FINISHED that never arrives.
    const truncError = truncatedChunks.find(
      (c) => c.type === 'RUN_ERROR',
    ) as any
    expect(truncError).toBeDefined()
    expect(truncError.message).toMatch(/without a terminal event/i)

    // Open TEXT_MESSAGE_START / TOOL_CALL_START must be sealed before
    // the RUN_ERROR so the StreamProcessor sees a balanced event stream.
    const types = truncatedChunks.map((c) => c.type as string)
    const textStart = types.indexOf('TEXT_MESSAGE_START')
    const textEnd = types.indexOf('TEXT_MESSAGE_END')
    expect(textStart).toBeGreaterThanOrEqual(0)
    expect(textEnd).toBeGreaterThan(textStart)
    const toolStart = types.indexOf('TOOL_CALL_START')
    const toolEnd = types.indexOf('TOOL_CALL_END')
    expect(toolStart).toBeGreaterThanOrEqual(0)
    expect(toolEnd).toBeGreaterThan(toolStart)
    const runError = types.indexOf('RUN_ERROR')
    expect(textEnd).toBeLessThan(runError)
    expect(toolEnd).toBeLessThan(runError)

    await collectChunks(
      chat({
        adapter,
        threadId: 'thread_trunc',
        messages: [{ role: 'user', content: 'Try again' }],
      }),
    )

    const secondPayload = mocks.interactionsCreateSpy.mock.calls[1]![0]
    expect(secondPayload.previous_interaction_id).toBeUndefined()
  })

  it('evicts on consumer abandonment via generator .return() (upstream break)', async () => {
    // The consumer stops iterating mid-stream BEFORE any terminal event.
    // The chatStream `finally` block must evict, otherwise a follow-up
    // call on the same threadId would silently inherit a stale id from
    // a transcript the server never finished.
    mocks.interactionsCreateSpy.mockResolvedValueOnce(
      mkStream([
        {
          event_type: 'interaction.created',
          interaction: { id: 'int_abandon', status: 'in_progress' },
        },
        {
          event_type: 'step.start',
          index: 0,
          step: { type: 'model_output' },
        },
        {
          event_type: 'step.delta',
          index: 0,
          delta: { type: 'text', text: 'first chunk' },
        },
        // (never reached — consumer breaks before this)
        {
          event_type: 'interaction.completed',
          interaction: { id: 'int_abandon', status: 'completed' },
        },
      ]),
    )
    mocks.interactionsCreateSpy.mockResolvedValueOnce(
      mkStream([
        {
          event_type: 'interaction.created',
          interaction: { id: 'int_fresh_after_abandon', status: 'in_progress' },
        },
        {
          event_type: 'interaction.completed',
          interaction: {
            id: 'int_fresh_after_abandon',
            status: 'completed',
          },
        },
      ]),
    )

    const adapter = createAdapter()
    const stream = chat({
      adapter,
      threadId: 'thread_abandon',
      messages: [{ role: 'user', content: 'Hi' }],
    })
    for await (const chunk of stream) {
      if (chunk.type === 'TEXT_MESSAGE_CONTENT') break
    }

    await collectChunks(
      chat({
        adapter,
        threadId: 'thread_abandon',
        messages: [{ role: 'user', content: 'Try again' }],
      }),
    )

    const secondPayload = mocks.interactionsCreateSpy.mock.calls[1]![0]
    expect(secondPayload.previous_interaction_id).toBeUndefined()
  })

  it('structuredOutput chains via the captured interactionId when composed after a chatStream on the same thread', async () => {
    // Regression: when an app composes a chatStream call (turn 1) and a
    // structured-output call (turn 2) on the same threadId with the
    // accumulated multi-turn history, the structured-output call must
    // pick up the id captured by chatStream. Otherwise
    // convertMessagesToInteractionsInput throws "cannot send prior
    // conversation history on a fresh interaction" on turn 2.
    //
    // Two mocked calls:
    //   1. Seed chatStream: a fresh single-user turn captures `int_seed`.
    //   2. structuredOutput on the seeded thread with multi-turn history.
    mocks.interactionsCreateSpy
      .mockResolvedValueOnce(
        mkStream([
          {
            event_type: 'interaction.created',
            interaction: { id: 'int_seed', status: 'in_progress' },
          },
          {
            event_type: 'step.start',
            index: 0,
            step: { type: 'model_output' },
          },
          {
            event_type: 'step.delta',
            index: 0,
            delta: { type: 'text', text: 'ack' },
          },
          { event_type: 'step.stop', index: 0 },
          {
            event_type: 'interaction.completed',
            interaction: { id: 'int_seed', status: 'completed' },
          },
        ]),
      )
      .mockResolvedValueOnce(
        mkStream([
          {
            event_type: 'interaction.created',
            interaction: { id: 'int_struct', status: 'in_progress' },
          },
          {
            event_type: 'step.delta',
            index: 0,
            delta: { type: 'text', text: '{"answer":"42"}' },
          },
          { event_type: 'step.stop', index: 0 },
          {
            event_type: 'interaction.completed',
            interaction: { id: 'int_struct', status: 'completed' },
          },
        ]),
      )

    const adapter = createAdapter()

    // Seed: a fresh single-user turn captures int_seed in the Map.
    await collectChunks(
      chat({
        adapter,
        threadId: 'thread_agentic',
        messages: [{ role: 'user', content: 'Compute the answer.' }],
      }),
    )

    // Compose: structuredOutput on the same threadId with multi-turn
    // history. Caller did NOT pass `previous_interaction_id` —
    // structuredOutput must pull `int_seed` from the Map.
    const result = await chat({
      adapter,
      threadId: 'thread_agentic',
      messages: [
        { role: 'user', content: 'Compute the answer.' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [
            {
              id: 'call_compute',
              type: 'function',
              function: { name: 'compute', arguments: '{}' },
            },
          ],
        },
        { role: 'tool', toolCallId: 'call_compute', content: '42' },
      ],
      outputSchema: z.object({ answer: z.string() }),
    })

    expect(result).toEqual({ answer: '42' })
    const structuredPayload = mocks.interactionsCreateSpy.mock.calls[1]![0]
    expect(structuredPayload.previous_interaction_id).toBe('int_seed')
    expect(structuredPayload.response_format).toMatchObject({
      type: 'text',
      mime_type: 'application/json',
    })
  })

  it('evicts on consumer abandonment AFTER RUN_FINISHED(tool_calls) — the tool-iteration that never happens', async () => {
    // Specifically guards against the regression from commit efc9394f:
    // a RUN_FINISHED(tool_calls) sets `sawTerminalEvent = true` and the
    // in-loop deliberately keeps the entry for the next iteration. If
    // the consumer then abandons (no next iteration), the finally block
    // must still evict — otherwise the entry leaks indefinitely.
    mocks.interactionsCreateSpy.mockResolvedValueOnce(
      mkStream([
        {
          event_type: 'interaction.created',
          interaction: { id: 'int_tool_abandon', status: 'in_progress' },
        },
        {
          event_type: 'step.start',
          index: 0,
          step: {
            type: 'function_call',
            id: 'call_y',
            name: 'lookup',
            arguments: { q: 'x' },
          },
        },
        { event_type: 'step.stop', index: 0 },
        {
          event_type: 'interaction.completed',
          interaction: {
            id: 'int_tool_abandon',
            status: 'requires_action',
          },
        },
      ]),
    )
    mocks.interactionsCreateSpy.mockResolvedValueOnce(
      mkStream([
        {
          event_type: 'interaction.created',
          interaction: {
            id: 'int_recovery_after_tool_abandon',
            status: 'in_progress',
          },
        },
        {
          event_type: 'interaction.completed',
          interaction: {
            id: 'int_recovery_after_tool_abandon',
            status: 'completed',
          },
        },
      ]),
    )

    const adapter = createAdapter()
    const stream = chat({
      adapter,
      threadId: 'thread_tool_abandon',
      messages: [{ role: 'user', content: 'Weather?' }],
      tools: [{ name: 'lookup', description: 'lookup' }],
    })
    for await (const chunk of stream) {
      // Abandon right after the run finishes with tool_calls — exactly
      // the spot where `sawTerminalEvent` is `true` but the entry was
      // intentionally retained.
      if (chunk.type === 'RUN_FINISHED') break
    }

    await collectChunks(
      chat({
        adapter,
        threadId: 'thread_tool_abandon',
        messages: [{ role: 'user', content: 'Different question' }],
      }),
    )

    const secondPayload = mocks.interactionsCreateSpy.mock.calls[1]![0]
    expect(secondPayload.previous_interaction_id).toBeUndefined()
  })
})

describe('GeminiTextInteractionsAdapter usage', () => {
  beforeEach(() => {
    mocks.interactionsCreateSpy.mockReset()
  })

  const usage = {
    total_input_tokens: 10,
    total_output_tokens: 4,
    total_cached_tokens: 6,
    total_thought_tokens: 3,
    input_tokens_by_modality: [{ modality: 'image', tokens: 8 }],
  }
  const expectedUsage = {
    promptTokens: 10,
    // Output plus thought tokens.
    completionTokens: 7,
    totalTokens: 17,
    promptTokensDetails: { imageTokens: 8, cachedTokens: 6 },
    completionTokensDetails: { reasoningTokens: 3 },
  }
  const chatOptions = {
    threadId: 'thread-1',
    model: 'gemini-2.5-flash' as const,
    messages: [{ role: 'user' as const, content: 'Give JSON' }],
    logger: testLogger,
  }
  const completed = (status: string, text?: string) =>
    mkStream([
      {
        event_type: 'interaction.created',
        interaction: { id: 'int_u', status: 'in_progress' },
      },
      ...(text
        ? [
            {
              event_type: 'step.delta',
              index: 0,
              delta: { type: 'text', text },
            },
          ]
        : []),
      {
        event_type: 'interaction.completed',
        interaction: { id: 'int_u', status, usage },
      },
    ])

  it('maps the full usage onto RUN_FINISHED', async () => {
    mocks.interactionsCreateSpy.mockResolvedValue(completed('completed', 'hi'))
    const chunks = await collectChunks(createAdapter().chatStream(chatOptions))
    const finished = chunks.find((c) => c.type === EventType.RUN_FINISHED)
    expect(finished?.type === EventType.RUN_FINISHED && finished.usage).toEqual(
      expectedUsage,
    )
  })

  it('keeps the usage on a failed interaction RUN_ERROR', async () => {
    mocks.interactionsCreateSpy.mockResolvedValue(completed('failed'))
    const chunks = await collectChunks(createAdapter().chatStream(chatOptions))
    expect(runErrorEvent(chunks)).toMatchObject({
      code: 'failed',
      usage: expectedUsage,
    })
  })

  it('keeps the usage on empty-response and parse-error structured stream errors', async () => {
    for (const [text, code] of [
      [undefined, 'empty-response'],
      ['{not json', 'parse-error'],
    ] as const) {
      mocks.interactionsCreateSpy.mockResolvedValueOnce(
        completed('completed', text),
      )
      const events = await collectChunks(
        createAdapter().structuredOutputStream({
          chatOptions,
          outputSchema: fooJsonSchema,
        }),
      )
      expect(runErrorEvent(events)).toMatchObject({
        code,
        usage: expectedUsage,
      })
    }
  })

  it('returns the usage from structuredOutput and keeps it on a parse error', async () => {
    const interaction = (text: string) => ({
      id: 'int_u',
      status: 'completed',
      steps: [{ type: 'model_output', content: [{ type: 'text', text }] }],
      usage,
    })
    mocks.interactionsCreateSpy.mockResolvedValueOnce(
      interaction('{"foo":"bar"}'),
    )
    const result = await createAdapter().structuredOutput({
      chatOptions,
      outputSchema: fooJsonSchema,
    })
    expect(result.usage).toEqual(expectedUsage)

    mocks.interactionsCreateSpy.mockResolvedValueOnce(interaction('{not json'))
    const error = await createAdapter()
      .structuredOutput({ chatOptions, outputSchema: fooJsonSchema })
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(Error)
    expect(error).toMatchObject({ usage: expectedUsage })
  })
})
