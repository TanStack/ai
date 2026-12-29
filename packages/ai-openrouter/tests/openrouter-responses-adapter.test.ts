import { beforeEach, describe, expect, it, vi } from 'vitest'
import { EventType, chat } from '@tanstack/ai'
import { resolveDebugOption } from '@tanstack/ai/adapter-internals'
import { ResponsesRequest$outboundSchema } from '@openrouter/sdk/models'
import { createOpenRouterResponsesText } from '../src/adapters/responses-text'
import { createToolInputNormalizer } from '../src/internal/responses-tool-converter'
import { webSearchTool } from '../src/tools/web-search-tool'
import { webFetchTool } from '../src/tools/web-fetch-tool'
import type { AdapterYieldChunk, Tool } from '@tanstack/ai'

const testLogger = resolveDebugOption(false)
let mockSend: any
let lastOpenRouterConfig: any

vi.mock('../src/client', () => ({
  createOpenRouterResponsesClient: (config?: unknown) => {
    lastOpenRouterConfig = config
    return {
      beta: {
        responses: {
          send: (...args: Array<unknown>) => mockSend(...args),
        },
      },
    }
  },
  // One cross-adapter test builds the chat adapter. It never sends.
  createOpenRouterChatClient: () => ({}),
}))

const createAdapter = () =>
  createOpenRouterResponsesText('openai/gpt-4o-mini', 'test-key')

const weatherTool: Tool = {
  name: 'lookup_weather',
  description: 'Return the forecast for a location',
}

function createAsyncIterable<T>(chunks: Array<T>): AsyncIterable<T> {
  return {
    [Symbol.asyncIterator]() {
      let index = 0
      return {
        // eslint-disable-next-line @typescript-eslint/require-await
        async next() {
          if (index < chunks.length) {
            return { value: chunks[index++]!, done: false }
          }
          return { value: undefined as T, done: true }
        },
      }
    },
  }
}

// Yields the chunks, then never ends (the HTTP body stays open).
// `state.returned` is true once the consumer releases the iterator.
function createOpenAsyncIterable<T>(chunks: Array<T>) {
  const state = { returned: false }
  const iterable: AsyncIterable<T> = {
    [Symbol.asyncIterator]() {
      let index = 0
      return {
        next() {
          if (index < chunks.length) {
            return Promise.resolve({ value: chunks[index++]!, done: false })
          }
          return new Promise<IteratorResult<T>>(() => {})
        },
        return() {
          state.returned = true
          return Promise.resolve({ value: undefined as T, done: true })
        },
      }
    },
  }
  return { iterable, state }
}

function timeout(ms: number): Promise<'timeout'> {
  return new Promise((resolve) => setTimeout(() => resolve('timeout'), ms))
}

function setupMockSdkClient(
  streamEvents: Array<Record<string, unknown>>,
  nonStreamResult?: Record<string, unknown>,
) {
  mockSend = vi.fn().mockImplementation((params) => {
    if (params.responsesRequest?.stream) {
      return Promise.resolve(createAsyncIterable(streamEvents))
    }
    return Promise.resolve(nonStreamResult)
  })
}

describe('OpenRouter responses adapter — request shape', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('sends reasoning effort, a summary, and the token budget', async () => {
    setupMockSdkClient([])
    const adapter = createOpenRouterResponsesText(
      'google/gemini-2.5-pro-preview',
      'test-key',
    )

    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'test' }],
      reasoning: { level: 'high', budgetTokens: 4000 },
    })) {
      // consume
    }

    const params = mockSend.mock.calls[0]![0].responsesRequest
    expect(params.reasoning).toEqual({
      effort: 'high',
      summary: 'auto',
      maxTokens: 4000,
    })
    const serialized = ResponsesRequest$outboundSchema.parse(params)
    expect(serialized.reasoning).toEqual({
      effort: 'high',
      summary: 'auto',
      max_tokens: 4000,
    })
  })

  it('maps options into the Responses API payload (snake → camel)', async () => {
    setupMockSdkClient([
      {
        type: 'response.completed',
        sequenceNumber: 1,
        response: {
          model: 'openai/gpt-4o-mini',
          output: [],
          usage: { inputTokens: 5, outputTokens: 2, totalTokens: 7 },
        },
      },
    ])

    const adapter = createAdapter()

    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      systemPrompts: ['Stay concise'],
      messages: [{ role: 'user', content: 'How is the weather?' }],
      tools: [weatherTool],
      modelOptions: {
        temperature: 0.25,
        topP: 0.6,
        maxOutputTokens: 1024,
        toolChoice: 'auto' as any,
      },
    })) {
      // consume
    }

    expect(mockSend).toHaveBeenCalledTimes(1)
    const [rawParams] = mockSend.mock.calls[0]!
    const params = rawParams.responsesRequest

    // Top-level camelCase keys reach the SDK.
    expect(params.model).toBe('openai/gpt-4o-mini')
    expect(params.temperature).toBe(0.25)
    expect(params.topP).toBe(0.6)
    expect(params.maxOutputTokens).toBe(1024)
    expect(params.toolChoice).toBe('auto')
    expect(params.instructions).toBe('Stay concise')
    expect(params.stream).toBe(true)

    // Tools land in OpenRouter's flat Responses function-tool shape.
    expect(Array.isArray(params.tools)).toBe(true)
    expect(params.tools[0]).toMatchObject({
      type: 'function',
      name: 'lookup_weather',
    })

    // The wire-format outboundSchema must accept the params — if camelCase
    // keys are still snake_case (silently stripped by Zod), this throws.
    const serialized = ResponsesRequest$outboundSchema.parse(params)
    expect(serialized).toHaveProperty('model', 'openai/gpt-4o-mini')
    expect(serialized).toHaveProperty('temperature', 0.25)
    expect(serialized).toHaveProperty('top_p', 0.6)
    expect(serialized).toHaveProperty('max_output_tokens', 1024)
    expect(serialized).toHaveProperty('tool_choice', 'auto')
  })

  it('walks input[] camel-casing call_id and image_url so Zod does not strip them', async () => {
    setupMockSdkClient([
      {
        type: 'response.completed',
        sequenceNumber: 1,
        response: {
          model: 'openai/gpt-4o-mini',
          output: [],
          usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        },
      },
    ])

    const adapter = createAdapter()
    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      messages: [
        {
          role: 'assistant',
          content: null,
          toolCalls: [
            {
              id: 'call_abc',
              type: 'function',
              function: { name: 'lookup_weather', arguments: '{"x":1}' },
            },
          ],
        },
        { role: 'tool', toolCallId: 'call_abc', content: '{"temp":72}' },
      ],
    })) {
      // consume
    }

    const params = mockSend.mock.calls[0]![0].responsesRequest
    const fcOutput = params.input.find(
      (i: any) => i.type === 'function_call_output',
    )
    // call_id was snake_case from the base; we must hand the SDK camelCase
    // or Zod silently strips it and the tool result detaches from its call.
    expect(fcOutput).toBeDefined()
    expect(fcOutput.callId).toBe('call_abc')
    expect(fcOutput).not.toHaveProperty('call_id')
  })

  it('applies modelOptions.variant as a `:suffix` to the model id', async () => {
    setupMockSdkClient([
      {
        type: 'response.completed',
        sequenceNumber: 1,
        response: {
          model: 'openai/gpt-4o-mini:thinking',
          output: [],
          usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        },
      },
    ])
    const adapter = createAdapter()
    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      modelOptions: { variant: 'thinking' as any },
    })) {
      // consume
    }
    const params = mockSend.mock.calls[0]![0].responsesRequest
    expect(params.model).toBe('openai/gpt-4o-mini:thinking')
  })

  it('does not forward root observability metadata; modelOptions.metadata reaches the wire (#735)', async () => {
    setupMockSdkClient([
      {
        type: 'response.completed',
        sequenceNumber: 1,
        response: {
          model: 'openai/gpt-4o-mini',
          output: [],
          usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        },
      },
    ])
    const adapter = createAdapter()
    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      // Root `metadata` is observability-only and may carry structured
      // values; the SDK validates wire `metadata` as `Record<string,
      // string>`, so forwarding it fails client-side Zod validation.
      metadata: { tags: ['a', 'b'], prompt: { name: 'p', version: 1 } },
      // `modelOptions.metadata` is the typed home for wire metadata and
      // must not be clobbered by root metadata.
      modelOptions: { metadata: { env: 'test' } },
    })) {
      // consume
    }
    const params = mockSend.mock.calls[0]![0].responsesRequest
    expect(params.metadata).toEqual({ env: 'test' })
  })

  it('omits wire metadata entirely when only root observability metadata is set (#735)', async () => {
    setupMockSdkClient([
      {
        type: 'response.completed',
        sequenceNumber: 1,
        response: {
          model: 'openai/gpt-4o-mini',
          output: [],
          usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        },
      },
    ])
    const adapter = createAdapter()
    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      metadata: { observationName: 'my-call' },
    })) {
      // consume
    }
    const params = mockSend.mock.calls[0]![0].responsesRequest
    expect(params).not.toHaveProperty('metadata')
  })

  it('rejects webSearchTool() as RUN_ERROR pointing at the chat adapter', async () => {
    const adapter = createAdapter()
    const ws = webSearchTool() as Tool
    const events: Array<AdapterYieldChunk> = []
    for await (const evt of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini' as any,
      messages: [{ role: 'user', content: 'hi' }],
      tools: [ws],
      logger: testLogger,
    })) {
      events.push(evt)
    }
    const runError = events.find(
      (
        e,
      ): e is Extract<
        AdapterYieldChunk,
        { type: typeof EventType.RUN_ERROR }
      > => e.type === EventType.RUN_ERROR,
    )
    expect(runError).toBeDefined()
    expect(runError!.message).toMatch(/openRouterText/)
  })

  it('rejects webFetchTool() as RUN_ERROR pointing at the chat adapter', async () => {
    const adapter = createAdapter()
    const wf = webFetchTool() as Tool
    const events: Array<AdapterYieldChunk> = []
    for await (const evt of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini' as any,
      messages: [{ role: 'user', content: 'hi' }],
      tools: [wf],
      logger: testLogger,
    })) {
      events.push(evt)
    }
    const runError = events.find(
      (
        e,
      ): e is Extract<
        AdapterYieldChunk,
        { type: typeof EventType.RUN_ERROR }
      > => e.type === EventType.RUN_ERROR,
    )
    expect(runError).toBeDefined()
    expect(runError!.message).toMatch(/webFetchTool/)
    expect(runError!.message).toMatch(/openRouterText/)
  })

  it('falls back audio URL → input_file (chat-completions audio input is base64-only)', async () => {
    setupMockSdkClient([
      {
        type: 'response.completed',
        sequenceNumber: 1,
        response: {
          model: 'm',
          output: [],
          usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        },
      },
    ])
    const adapter = createAdapter()
    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'audio',
              source: {
                type: 'url',
                value: 'https://example.com/clip.mp3',
              } as any,
            } as any,
          ],
        },
      ],
    })) {
      // consume
    }
    const params = mockSend.mock.calls[0]![0].responsesRequest
    const userMsg = params.input.find((i: any) => i.role === 'user')
    expect(userMsg).toBeDefined()
    const audioPart = userMsg.content.find((p: any) => p.type === 'input_file')
    expect(audioPart).toBeDefined()
    expect(audioPart.fileUrl).toBe('https://example.com/clip.mp3')
  })

  it('builds fileData data URI for inline document parts', async () => {
    setupMockSdkClient([
      {
        type: 'response.completed',
        sequenceNumber: 1,
        response: {
          model: 'm',
          output: [],
          usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        },
      },
    ])
    const adapter = createAdapter()
    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'document',
              source: {
                type: 'data',
                value: 'aGVsbG8=',
                mimeType: 'application/pdf',
              } as any,
            } as any,
          ],
        },
      ],
    })) {
      // consume
    }
    const params = mockSend.mock.calls[0]![0].responsesRequest
    const userMsg = params.input.find((i: any) => i.role === 'user')
    const docPart = userMsg.content.find((p: any) => p.type === 'input_file')
    expect(docPart).toBeDefined()
    expect(docPart.fileData).toBe('data:application/pdf;base64,aGVsbG8=')
    // Survives the SDK's outbound Zod schema (key strip would drop fileData)
    const serialized = ResponsesRequest$outboundSchema.parse(params)
    expect(JSON.stringify(serialized)).toContain(
      'data:application/pdf;base64,aGVsbG8=',
    )
  })

  it('defaults image data-URI mimeType to application/octet-stream when omitted', async () => {
    setupMockSdkClient([
      {
        type: 'response.completed',
        sequenceNumber: 1,
        response: {
          model: 'm',
          output: [],
          usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        },
      },
    ])
    const adapter = createAdapter()
    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'image',
              source: { type: 'data', value: 'aGVsbG8=' } as any,
            } as any,
          ],
        },
      ],
    })) {
      // consume
    }
    const params = mockSend.mock.calls[0]![0].responsesRequest
    const userMsg = params.input.find((i: any) => i.role === 'user')
    const imgPart = userMsg.content.find((p: any) => p.type === 'input_image')
    expect(imgPart).toBeDefined()
    expect(imgPart.imageUrl).toBe(
      'data:application/octet-stream;base64,aGVsbG8=',
    )
  })

  it('routes video parts as input_video with camelCase videoUrl that survives Zod', async () => {
    setupMockSdkClient([
      {
        type: 'response.completed',
        sequenceNumber: 1,
        response: {
          model: 'm',
          output: [],
          usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        },
      },
    ])
    const adapter = createAdapter()
    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'video',
              source: { value: 'https://example.com/v.mp4' } as any,
            } as any,
          ],
        },
      ],
    })) {
      // consume
    }
    const params = mockSend.mock.calls[0]![0].responsesRequest
    const userMsg = params.input.find((i: any) => i.role === 'user')
    const videoPart = userMsg.content.find((p: any) => p.type === 'input_video')
    expect(videoPart).toBeDefined()
    expect(videoPart.videoUrl).toBe('https://example.com/v.mp4')
    // The outbound schema would strip the camelCase videoUrl if the converter
    // emitted snake_case (or any other key shape).
    const serialized = ResponsesRequest$outboundSchema.parse(params)
    expect(JSON.stringify(serialized)).toContain('https://example.com/v.mp4')
  })

  it('stringifies object-shaped assistant tool-call arguments for the SDK', async () => {
    setupMockSdkClient([
      {
        type: 'response.completed',
        sequenceNumber: 1,
        response: {
          model: 'm',
          output: [],
          usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        },
      },
    ])
    const adapter = createAdapter()
    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      messages: [
        {
          role: 'assistant',
          content: null,
          toolCalls: [
            {
              id: 'call_obj',
              type: 'function',
              function: {
                name: 'lookup_weather',
                arguments: { location: 'Berlin' } as any,
              },
            },
          ],
        },
        { role: 'tool', toolCallId: 'call_obj', content: '{"temp":72}' },
      ],
    })) {
      // consume
    }
    const params = mockSend.mock.calls[0]![0].responsesRequest
    const fnCall = params.input.find(
      (i: any) => i.type === 'function_call' && i.callId === 'call_obj',
    )
    expect(fnCall).toBeDefined()
    expect(typeof fnCall.arguments).toBe('string')
    expect(JSON.parse(fnCall.arguments)).toEqual({ location: 'Berlin' })
  })

  it('extracts text from array-shaped tool message content rather than JSON-stringifying parts', async () => {
    setupMockSdkClient([
      {
        type: 'response.completed',
        sequenceNumber: 1,
        response: {
          model: 'm',
          output: [],
          usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        },
      },
    ])
    const adapter = createAdapter()
    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      messages: [
        {
          role: 'assistant',
          content: null,
          toolCalls: [
            {
              id: 'call_arr',
              type: 'function',
              function: { name: 'lookup_weather', arguments: '{}' },
            },
          ],
        },
        {
          role: 'tool',
          toolCallId: 'call_arr',
          content: [
            { type: 'text', content: '{"temp":' } as any,
            { type: 'text', content: '72}' } as any,
          ] as any,
        },
      ],
    })) {
      // consume
    }
    const params = mockSend.mock.calls[0]![0].responsesRequest
    const fcOutput = params.input.find(
      (i: any) => i.type === 'function_call_output',
    )
    expect(fcOutput).toBeDefined()
    expect(fcOutput.output).toBe('{"temp":72}')
    expect(fcOutput.output).not.toContain('"type"')
  })

  it('throws on inline document data via chat-completions adapter (rejects base64 PDF inline)', async () => {
    // Cross-adapter assertion: the chat-completions sibling must throw on
    // inline document data so callers know to use the Responses adapter.
    const { createOpenRouterText } = await import('../src/adapters/text')
    const chatAdapter = createOpenRouterText('openai/gpt-4o-mini' as any, 'k')
    const events: Array<AdapterYieldChunk> = []
    for await (const evt of chatAdapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini',
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'document',
              source: { type: 'data', value: 'aGVsbG8=' } as any,
            } as any,
          ],
        },
      ],
      logger: testLogger,
    })) {
      events.push(evt)
    }
    const runError = events.find(
      (
        e,
      ): e is Extract<
        AdapterYieldChunk,
        { type: typeof EventType.RUN_ERROR }
      > => e.type === EventType.RUN_ERROR,
    )
    expect(runError).toBeDefined()
    expect(runError!.message.toLowerCase()).toMatch(
      /inline.*document|document.*inline|responses adapter/,
    )
  })
})

describe('OpenRouter responses adapter — stream event bridge', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('reports RUN_ERROR when the stream ends before response.completed (#1447)', async () => {
    setupMockSdkClient([
      {
        type: 'response.created',
        sequenceNumber: 0,
        response: { model: 'm', output: [] },
      },
      {
        type: 'response.output_text.delta',
        sequenceNumber: 1,
        itemId: 'msg_1',
        outputIndex: 0,
        contentIndex: 0,
        delta: 'The answer is ',
      },
    ])
    const chunks: Array<AdapterYieldChunk> = []
    for await (const c of chat({
      threadId: 'thread-1',
      adapter: createAdapter(),
      messages: [{ role: 'user', content: 'hi' }],
    })) {
      chunks.push(c)
    }

    const last = chunks.at(-1)
    expect(last?.type).toBe('RUN_ERROR')
    if (last?.type === 'RUN_ERROR') {
      expect(last.code).toBe('incomplete-stream')
    }
    expect(chunks.some((c) => c.type === 'RUN_FINISHED')).toBe(false)
  })

  it('finishes chat() on response.completed without waiting for EOF (#1445)', async () => {
    const { iterable, state } = createOpenAsyncIterable([
      {
        type: 'response.created',
        sequenceNumber: 0,
        response: { model: 'm', output: [] },
      },
      {
        type: 'response.output_text.delta',
        sequenceNumber: 1,
        itemId: 'msg_1',
        outputIndex: 0,
        contentIndex: 0,
        delta: 'OK',
      },
      {
        type: 'response.completed',
        sequenceNumber: 2,
        response: {
          model: 'm',
          output: [],
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        },
      },
    ])
    mockSend = vi.fn().mockResolvedValue(iterable)
    const chunks: Array<AdapterYieldChunk> = []
    const run = (async () => {
      for await (const c of chat({
        threadId: 'thread-1',
        adapter: createAdapter(),
        messages: [{ role: 'user', content: 'hi' }],
      })) {
        chunks.push(c)
      }
      return 'finished' as const
    })()

    expect(await Promise.race([run, timeout(1000)])).toBe('finished')
    expect(chunks.at(-1)?.type).toBe('RUN_FINISHED')
    expect(state.returned).toBe(true)
  })

  it('finishes structuredOutputStream on response.completed without waiting for EOF (#1445)', async () => {
    const { iterable, state } = createOpenAsyncIterable([
      {
        type: 'response.created',
        sequenceNumber: 0,
        response: { model: 'm', output: [] },
      },
      {
        type: 'response.output_text.delta',
        sequenceNumber: 1,
        itemId: 'msg_1',
        outputIndex: 0,
        contentIndex: 0,
        delta: '{"name":"Alice"}',
      },
      {
        type: 'response.completed',
        sequenceNumber: 2,
        response: {
          model: 'm',
          output: [],
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        },
      },
    ])
    mockSend = vi.fn().mockResolvedValue(iterable)
    const chunks: Array<AdapterYieldChunk> = []
    const run = (async () => {
      for await (const c of createAdapter().structuredOutputStream({
        chatOptions: {
          threadId: 'thread-1',
          model: 'openai/gpt-4o-mini' as any,
          messages: [{ role: 'user', content: 'profile?' }],
          logger: testLogger,
        },
        outputSchema: {
          type: 'object',
          properties: { name: { type: 'string' } },
          required: ['name'],
        },
      })) {
        chunks.push(c)
      }
      return 'finished' as const
    })()

    expect(await Promise.race([run, timeout(1000)])).toBe('finished')
    expect(chunks.at(-1)?.type).toBe('RUN_FINISHED')
    expect(state.returned).toBe(true)
  })

  it('reports structuredOutputStream EOF without response.completed after valid JSON', async () => {
    setupMockSdkClient([
      {
        type: 'response.created',
        sequenceNumber: 0,
        response: { model: 'm', output: [] },
      },
      {
        type: 'response.output_text.delta',
        sequenceNumber: 1,
        itemId: 'msg_1',
        outputIndex: 0,
        contentIndex: 0,
        delta: '{"name":"Alice"}',
      },
    ])
    const chunks: Array<AdapterYieldChunk> = []
    for await (const c of createAdapter().structuredOutputStream({
      chatOptions: {
        threadId: 'thread-1',
        model: 'openai/gpt-4o-mini' as any,
        messages: [{ role: 'user', content: 'profile?' }],
        logger: testLogger,
      },
      outputSchema: {
        type: 'object',
        properties: { name: { type: 'string' } },
        required: ['name'],
      },
    })) {
      chunks.push(c)
    }

    expect(chunks.at(-1)).toMatchObject({
      type: 'RUN_ERROR',
      code: 'incomplete-stream',
    })
    expect(
      chunks.some(
        (c) => c.type === 'CUSTOM' && c.name === 'structured-output.complete',
      ),
    ).toBe(false)
  })

  it('routes text deltas through TEXT_MESSAGE_* lifecycle', async () => {
    setupMockSdkClient([
      {
        type: 'response.created',
        sequenceNumber: 0,
        response: { model: 'm', output: [] },
      },
      {
        type: 'response.output_text.delta',
        sequenceNumber: 1,
        itemId: 'msg_1',
        outputIndex: 0,
        contentIndex: 0,
        delta: 'Hello ',
      },
      {
        type: 'response.output_text.delta',
        sequenceNumber: 2,
        itemId: 'msg_1',
        outputIndex: 0,
        contentIndex: 0,
        delta: 'world',
      },
      {
        type: 'response.completed',
        sequenceNumber: 3,
        response: {
          model: 'm',
          output: [],
          usage: { inputTokens: 1, outputTokens: 2, totalTokens: 3 },
        },
      },
    ])
    const adapter = createAdapter()
    const chunks: Array<AdapterYieldChunk> = []
    for await (const c of chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
    })) {
      chunks.push(c)
    }

    const text = chunks.filter((c) => c.type === 'TEXT_MESSAGE_CONTENT')
    expect(text.map((c: any) => c.delta)).toEqual(['Hello ', 'world'])

    const finished = chunks.find((c) => c.type === 'RUN_FINISHED') as any
    expect(finished).toBeDefined()
    // Usage shape is mapped from camel to snake before the base reads it.
    expect(finished.usage).toEqual({
      promptTokens: 1,
      completionTokens: 2,
      totalTokens: 3,
    })
  })

  it('recovers final text from response.completed when no text was streamed', async () => {
    setupMockSdkClient([
      {
        type: 'response.created',
        sequenceNumber: 0,
        response: { model: 'm', output: [] },
      },
      {
        type: 'response.content_part.added',
        sequenceNumber: 1,
        outputIndex: 0,
        contentIndex: 0,
        itemId: 'msg_1',
        part: { type: 'output_text', text: '' },
      },
      {
        type: 'response.completed',
        sequenceNumber: 2,
        response: {
          model: 'm',
          output: [
            {
              id: 'msg_1',
              type: 'message',
              role: 'assistant',
              status: 'completed',
              content: [
                {
                  type: 'output_text',
                  text: 'Recovered final answer',
                  annotations: [],
                },
              ],
            },
          ],
          usage: { inputTokens: 5, outputTokens: 3, totalTokens: 8 },
        },
      },
    ])
    const adapter = createAdapter()
    const chunks: Array<AdapterYieldChunk> = []

    for await (const chunk of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini' as any,
      messages: [{ role: 'user', content: 'Answer carefully' }],
      logger: testLogger,
    })) {
      chunks.push(chunk)
    }

    const contentChunks = chunks.filter(
      (chunk) => chunk.type === EventType.TEXT_MESSAGE_CONTENT,
    )
    expect(contentChunks).toHaveLength(1)
    expect(contentChunks[0]).toMatchObject({
      delta: 'Recovered final answer',
      content: 'Recovered final answer',
    })

    const eventTypes = chunks.map((chunk) => chunk.type)
    const startIndex = eventTypes.indexOf(EventType.TEXT_MESSAGE_START)
    const contentIndex = eventTypes.indexOf(EventType.TEXT_MESSAGE_CONTENT)
    const endIndex = eventTypes.indexOf(EventType.TEXT_MESSAGE_END)
    const finishedIndex = eventTypes.indexOf(EventType.RUN_FINISHED)
    expect(startIndex).toBeGreaterThanOrEqual(0)
    expect(contentIndex).toBeGreaterThan(startIndex)
    expect(endIndex).toBeGreaterThan(contentIndex)
    expect(finishedIndex).toBeGreaterThan(endIndex)
  })

  it('recovers final text from response.output_text.done when no delta was streamed', async () => {
    setupMockSdkClient([
      {
        type: 'response.created',
        sequenceNumber: 0,
        response: { model: 'm', output: [] },
      },
      {
        type: 'response.output_text.done',
        sequenceNumber: 1,
        outputIndex: 0,
        contentIndex: 0,
        itemId: 'msg_1',
        logprobs: [],
        text: 'Recovered done-event answer',
      },
      {
        type: 'response.completed',
        sequenceNumber: 2,
        response: {
          model: 'm',
          output: [],
          usage: { inputTokens: 5, outputTokens: 3, totalTokens: 8 },
        },
      },
    ])
    const adapter = createAdapter()
    const chunks: Array<AdapterYieldChunk> = []

    for await (const chunk of adapter.chatStream({
      threadId: 'thread-1',
      model: adapter.model,
      messages: [{ role: 'user', content: 'Answer carefully' }],
      logger: testLogger,
    })) {
      chunks.push(chunk)
    }

    expect(
      chunks.filter((chunk) => chunk.type === EventType.TEXT_MESSAGE_CONTENT),
    ).toEqual([
      expect.objectContaining({
        delta: 'Recovered done-event answer',
        content: 'Recovered done-event answer',
      }),
    ])
  })

  it('recovers final text from response.completed outputText', async () => {
    setupMockSdkClient([
      {
        type: 'response.created',
        sequenceNumber: 0,
        response: { model: 'm', output: [] },
      },
      {
        type: 'response.completed',
        sequenceNumber: 1,
        response: {
          model: 'm',
          output: [],
          outputText: 'Recovered outputText answer',
          usage: { inputTokens: 5, outputTokens: 3, totalTokens: 8 },
        },
      },
    ])
    const adapter = createAdapter()
    const chunks: Array<AdapterYieldChunk> = []

    for await (const chunk of adapter.chatStream({
      threadId: 'thread-1',
      model: adapter.model,
      messages: [{ role: 'user', content: 'Answer carefully' }],
      logger: testLogger,
    })) {
      chunks.push(chunk)
    }

    expect(
      chunks.filter((chunk) => chunk.type === EventType.TEXT_MESSAGE_CONTENT),
    ).toEqual([
      expect.objectContaining({
        delta: 'Recovered outputText answer',
        content: 'Recovered outputText answer',
      }),
    ])
  })

  it('recovers final text from raw response.completed output_text', async () => {
    setupMockSdkClient([
      {
        isUnknown: true,
        raw: {
          type: 'response.completed',
          sequence_number: 1,
          response: {
            model: 'm',
            output: [],
            output_text: 'Recovered raw output_text answer',
            usage: {
              input_tokens: 5,
              output_tokens: 3,
              total_tokens: 8,
            },
          },
        },
      },
    ])
    const adapter = createAdapter()
    const chunks: Array<AdapterYieldChunk> = []

    for await (const chunk of adapter.chatStream({
      threadId: 'thread-1',
      model: adapter.model,
      messages: [{ role: 'user', content: 'Answer carefully' }],
      logger: testLogger,
    })) {
      chunks.push(chunk)
    }

    expect(
      chunks.filter((chunk) => chunk.type === EventType.TEXT_MESSAGE_CONTENT),
    ).toEqual([
      expect.objectContaining({
        delta: 'Recovered raw output_text answer',
        content: 'Recovered raw output_text answer',
      }),
    ])
  })

  it('routes function-call args through TOOL_CALL_START/ARGS/END', async () => {
    setupMockSdkClient([
      {
        type: 'response.created',
        sequenceNumber: 0,
        response: { model: 'm', output: [] },
      },
      {
        type: 'response.output_item.added',
        sequenceNumber: 1,
        outputIndex: 0,
        item: {
          type: 'function_call',
          id: 'item_1',
          callId: 'call_abc',
          name: 'lookup_weather',
          arguments: '',
        },
      },
      {
        type: 'response.function_call_arguments.delta',
        sequenceNumber: 2,
        itemId: 'item_1',
        outputIndex: 0,
        delta: '{"location":"Berlin"}',
      },
      {
        type: 'response.function_call_arguments.done',
        sequenceNumber: 3,
        itemId: 'item_1',
        outputIndex: 0,
        arguments: '{"location":"Berlin"}',
      },
      {
        type: 'response.completed',
        sequenceNumber: 4,
        response: {
          model: 'm',
          output: [{ type: 'function_call' }],
          usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        },
      },
    ])

    const adapter = createAdapter()
    const chunks: Array<AdapterYieldChunk> = []
    for await (const c of chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      tools: [weatherTool],
    })) {
      chunks.push(c)
    }

    const start = chunks.find((c) => c.type === 'TOOL_CALL_START') as any
    expect(start).toMatchObject({
      type: 'TOOL_CALL_START',
      toolCallId: 'call_abc',
      toolCallName: 'lookup_weather',
      metadata: { itemId: 'item_1' },
    })

    const args = chunks.filter((c) => c.type === 'TOOL_CALL_ARGS') as any[]
    expect(args.length).toBe(1)
    expect(args[0]!.toolCallId).toBe('call_abc')
    expect(args[0]!.delta).toBe('{"location":"Berlin"}')

    const end = chunks.find((c) => c.type === 'TOOL_CALL_END') as any
    expect(end.toolCallId).toBe('call_abc')
    expect(end.input).toEqual({ location: 'Berlin' })

    const finished = chunks.find((c) => c.type === 'RUN_FINISHED')
    if (finished === undefined) {
      throw new Error('expected RUN_FINISHED')
    }
    expect(finished.metadata?.tanstack?.finishReason).toBe('tool_calls')
  })

  it('drops an arguments delta that arrives after the call ended', async () => {
    setupMockSdkClient([
      {
        type: 'response.created',
        sequenceNumber: 0,
        response: { model: 'm', output: [] },
      },
      {
        type: 'response.output_item.added',
        sequenceNumber: 1,
        outputIndex: 0,
        item: {
          type: 'function_call',
          id: 'item_1',
          callId: 'call_abc',
          name: 'lookup_weather',
          arguments: '',
        },
      },
      {
        type: 'response.function_call_arguments.delta',
        sequenceNumber: 2,
        itemId: 'item_1',
        outputIndex: 0,
        delta: '{"location":"Berlin"}',
      },
      {
        type: 'response.function_call_arguments.done',
        sequenceNumber: 3,
        itemId: 'item_1',
        outputIndex: 0,
        arguments: '{"location":"Berlin"}',
      },
      // A proxy or replay re-sends a delta for the closed call.
      {
        type: 'response.function_call_arguments.delta',
        sequenceNumber: 4,
        itemId: 'item_1',
        outputIndex: 0,
        delta: '}',
      },
      {
        type: 'response.completed',
        sequenceNumber: 5,
        response: {
          model: 'm',
          output: [{ type: 'function_call' }],
          usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        },
      },
    ])

    const adapter = createAdapter()
    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini' as any,
      messages: [{ role: 'user', content: 'hi' }],
      tools: [weatherTool],
      logger: testLogger,
    })) {
      chunks.push(chunk)
    }

    const toolEvents = chunks.filter(
      (c) => 'toolCallId' in c && c.toolCallId === 'call_abc',
    )
    expect(toolEvents.map((c) => c.type)).toEqual([
      'TOOL_CALL_START',
      'TOOL_CALL_ARGS',
      'TOOL_CALL_END',
    ])
    expect(toolEvents[2]).toMatchObject({
      input: { location: 'Berlin' },
    })
  })

  // Strict tools reach the model with optionals widened to required +
  // nullable, so an omitted optional comes back as `null`. Only those nulls are
  // stripped; a genuine `.nullable()` null stays. Each row delivers the
  // arguments through a different TOOL_CALL_END emit path.
  const widenedArguments =
    '{"guitar":"Martin D-28","color":null,"strings":{"gauges":["10","46"],"brand":null},"note":null,"case":null,"pickup":{"store":"Berlin","date":null}}'
  const widenedCall = {
    type: 'function_call',
    id: 'item_1',
    callId: 'call_abc',
    name: 'recommend_guitar',
  }
  const widenedCallAdded = {
    type: 'response.output_item.added',
    sequenceNumber: 1,
    outputIndex: 0,
    item: { ...widenedCall, arguments: '' },
  }
  it.each([
    {
      path: 'function_call_arguments.done',
      events: [
        widenedCallAdded,
        {
          type: 'response.function_call_arguments.done',
          sequenceNumber: 2,
          itemId: 'item_1',
          outputIndex: 0,
          arguments: widenedArguments,
        },
      ],
      completedOutput: [{ type: 'function_call' }],
    },
    {
      path: 'output_item.done backfill',
      events: [
        widenedCallAdded,
        {
          type: 'response.output_item.done',
          sequenceNumber: 2,
          outputIndex: 0,
          item: { ...widenedCall, arguments: widenedArguments },
        },
      ],
      completedOutput: [],
    },
    {
      path: 'response.completed backfill',
      events: [],
      completedOutput: [{ ...widenedCall, arguments: widenedArguments }],
    },
  ])(
    'undoes strict null-widening on the $path path',
    async ({ events, completedOutput }) => {
      const strictTool: Tool = {
        name: 'recommend_guitar',
        description: 'Recommend a guitar',
        inputSchema: {
          type: 'object',
          properties: {
            guitar: { type: 'string' },
            color: { type: 'string' },
            strings: {
              type: 'object',
              properties: {
                gauges: { type: 'array', items: { type: 'string' } },
                brand: { type: 'string' },
              },
              required: ['gauges'],
            },
            note: { type: ['string', 'null'] },
            case: { anyOf: [{ type: 'string' }, { type: 'null' }] },
            pickup: {
              anyOf: [
                {
                  type: 'object',
                  properties: {
                    store: { type: 'string' },
                    date: { type: 'string' },
                  },
                  required: ['store'],
                },
                { type: 'null' },
              ],
            },
          },
          required: ['guitar', 'note', 'pickup'],
        },
      }
      setupMockSdkClient([
        {
          type: 'response.created',
          sequenceNumber: 0,
          response: { model: 'm', output: [] },
        },
        ...events,
        {
          type: 'response.completed',
          sequenceNumber: 3,
          response: {
            model: 'm',
            output: completedOutput,
            usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
          },
        },
      ])

      const chunks: Array<AdapterYieldChunk> = []
      for await (const c of createAdapter().chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'openai/gpt-4o-mini',
        messages: [{ role: 'user', content: 'Hello' }],
        tools: [strictTool],
      })) {
        chunks.push(c)
      }

      const end = chunks.find((c) => c.type === 'TOOL_CALL_END')
      if (end?.type !== 'TOOL_CALL_END') {
        throw new Error('expected TOOL_CALL_END')
      }
      expect(end.input).toEqual({
        guitar: 'Martin D-28',
        strings: { gauges: ['10', '46'] },
        note: null,
        case: null,
        pickup: { store: 'Berlin' },
      })
    },
  )

  it('preserves a streamed function-call name when later items omit it', async () => {
    setupMockSdkClient([
      {
        type: 'response.output_item.added',
        sequenceNumber: 0,
        outputIndex: 0,
        item: {
          type: 'function_call',
          id: 'item_1',
          callId: 'call_abc',
          arguments: '',
        },
      },
      {
        type: 'response.output_item.added',
        sequenceNumber: 1,
        outputIndex: 0,
        item: {
          type: 'function_call',
          id: 'item_1',
          callId: 'call_abc',
          name: 'lookup_weather',
          arguments: '',
        },
      },
      {
        type: 'response.output_item.done',
        sequenceNumber: 2,
        outputIndex: 0,
        item: {
          type: 'function_call',
          id: 'item_1',
          callId: 'call_abc',
          arguments: '{"location":"Berlin"}',
        },
      },
      {
        type: 'response.completed',
        sequenceNumber: 3,
        response: {
          model: 'm',
          output: [],
          usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        },
      },
    ])

    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of chat({
      threadId: 'thread-1',
      adapter: createAdapter(),
      messages: [{ role: 'user', content: 'hi' }],
      tools: [weatherTool],
    })) {
      chunks.push(chunk)
    }

    expect(
      chunks.find((chunk) => chunk.type === 'TOOL_CALL_START'),
    ).toMatchObject({
      toolCallName: 'lookup_weather',
    })
    expect(
      chunks.find((chunk) => chunk.type === 'TOOL_CALL_END'),
    ).toMatchObject({
      toolCallId: 'call_abc',
      input: { location: 'Berlin' },
    })
  })

  describe('raw tool arguments', () => {
    type EndSite = 'arguments.done' | 'output_item.done' | 'response.completed'

    // Each site emits TOOL_CALL_END from a different event. Without a name on
    // output_item.added, args.done is deferred to a later backfill.
    function rawArgsStream(
      site: EndSite,
      raw: string,
    ): Array<Record<string, unknown>> {
      const named = {
        type: 'function_call',
        id: 'item_raw',
        callId: 'call_raw',
        name: 'lookup_weather',
      }
      return [
        {
          type: 'response.output_item.added',
          sequenceNumber: 0,
          outputIndex: 0,
          item:
            site === 'arguments.done'
              ? { ...named, arguments: '' }
              : {
                  type: 'function_call',
                  id: 'item_raw',
                  callId: 'call_raw',
                  arguments: '',
                },
        },
        {
          type: 'response.function_call_arguments.done',
          sequenceNumber: 1,
          itemId: 'item_raw',
          outputIndex: 0,
          arguments: raw,
        },
        ...(site === 'output_item.done'
          ? [
              {
                type: 'response.output_item.done',
                sequenceNumber: 2,
                outputIndex: 0,
                item: { ...named, arguments: raw },
              },
            ]
          : []),
        {
          type: 'response.completed',
          sequenceNumber: 3,
          response: {
            model: 'm',
            output: [{ ...named, arguments: raw }],
            usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
          },
        },
      ]
    }

    async function toolEnds(site: EndSite, raw: string) {
      setupMockSdkClient(rawArgsStream(site, raw))
      const chunks: Array<AdapterYieldChunk> = []
      for await (const chunk of createAdapter().chatStream({
        threadId: 'thread-1',
        model: 'openai/gpt-4o-mini',
        messages: [{ role: 'user', content: 'hi' }],
        tools: [weatherTool],
        logger: testLogger,
      })) {
        chunks.push(chunk)
      }
      return chunks.filter((chunk) => chunk.type === 'TOOL_CALL_END')
    }

    it.each<EndSite>([
      'arguments.done',
      'output_item.done',
      'response.completed',
    ])(
      'sends the raw argument string as args on TOOL_CALL_END (%s)',
      async (site) => {
        const ends = await toolEnds(site, '{"n": 1.50}')
        expect(ends).toHaveLength(1)
        expect(ends[0]).toMatchObject({
          toolCallId: 'call_raw',
          args: '{"n": 1.50}',
          input: { n: 1.5 },
        })
      },
    )

    it.each<EndSite>([
      'arguments.done',
      'output_item.done',
      'response.completed',
    ])('sends malformed arguments as args with no input (%s)', async (site) => {
      const ends = await toolEnds(site, '{"a":')
      expect(ends).toHaveLength(1)
      expect(ends[0]).toMatchObject({ toolCallId: 'call_raw', args: '{"a":' })
      expect(ends[0]).not.toHaveProperty('input')
    })
  })

  it('round-trips distinct Responses item and call IDs through a server tool', async () => {
    const firstTurn = [
      {
        type: 'response.created',
        sequenceNumber: 0,
        response: { model: 'm', output: [] },
      },
      {
        type: 'response.output_item.added',
        sequenceNumber: 1,
        outputIndex: 0,
        item: {
          type: 'function_call',
          id: 'item_1',
          callId: 'call_abc',
          name: 'lookup_weather',
          arguments: '',
        },
      },
      {
        type: 'response.function_call_arguments.done',
        sequenceNumber: 2,
        itemId: 'item_1',
        outputIndex: 0,
        arguments: '{"location":"Berlin"}',
      },
      {
        type: 'response.completed',
        sequenceNumber: 3,
        response: {
          model: 'm',
          output: [
            {
              type: 'function_call',
              id: 'item_1',
              callId: 'call_abc',
              name: 'lookup_weather',
              arguments: '{"location":"Berlin"}',
            },
          ],
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        },
      },
    ]
    const secondTurn = [
      {
        type: 'response.created',
        sequenceNumber: 0,
        response: { model: 'm', output: [] },
      },
      {
        type: 'response.output_text.delta',
        sequenceNumber: 1,
        itemId: 'msg_1',
        outputIndex: 0,
        contentIndex: 0,
        delta: 'Sunny',
      },
      {
        type: 'response.completed',
        sequenceNumber: 2,
        response: {
          model: 'm',
          output: [],
          usage: { inputTokens: 2, outputTokens: 1, totalTokens: 3 },
        },
      },
    ]
    mockSend = vi
      .fn()
      .mockResolvedValueOnce(createAsyncIterable(firstTurn))
      .mockResolvedValueOnce(createAsyncIterable(secondTurn))
    const execute = vi.fn().mockReturnValue({ temperature: 72 })

    for await (const _ of chat({
      threadId: 'thread-1',
      adapter: createAdapter(),
      messages: [{ role: 'user', content: 'How is the weather?' }],
      tools: [{ ...weatherTool, execute }],
    })) {
      // consume both agent-loop turns
    }

    expect(execute).toHaveBeenCalledOnce()
    expect(mockSend).toHaveBeenCalledTimes(2)
    const secondRequest = mockSend.mock.calls[1]![0].responsesRequest
    expect(secondRequest.input).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'function_call',
          id: 'item_1',
          callId: 'call_abc',
        }),
        expect.objectContaining({
          type: 'function_call_output',
          callId: 'call_abc',
        }),
      ]),
    )
    const serialized = ResponsesRequest$outboundSchema.parse(secondRequest)
    expect(serialized.input).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'function_call',
          id: 'item_1',
          call_id: 'call_abc',
        }),
        expect.objectContaining({
          type: 'function_call_output',
          call_id: 'call_abc',
        }),
      ]),
    )
  })

  it('emits parentMessageId on tool-first tool calls matching the assistant message id', async () => {
    // The function call streams before any text. parentMessageId must bind the
    // tool call to the same assistant message id the eventual TEXT_MESSAGE_START
    // uses so the message id stays stable mid-stream (#477).
    setupMockSdkClient([
      {
        type: 'response.created',
        sequenceNumber: 0,
        response: { model: 'm', output: [] },
      },
      {
        type: 'response.output_item.added',
        sequenceNumber: 1,
        outputIndex: 0,
        item: {
          type: 'function_call',
          id: 'item_tf',
          callId: 'call_tf',
          name: 'lookup_weather',
          arguments: '',
        },
      },
      {
        type: 'response.function_call_arguments.delta',
        sequenceNumber: 2,
        itemId: 'item_tf',
        outputIndex: 0,
        delta: '{"location":"Berlin"}',
      },
      {
        type: 'response.function_call_arguments.done',
        sequenceNumber: 3,
        itemId: 'item_tf',
        outputIndex: 0,
        arguments: '{"location":"Berlin"}',
      },
      {
        type: 'response.output_text.delta',
        sequenceNumber: 4,
        itemId: 'msg_tf',
        outputIndex: 1,
        contentIndex: 0,
        delta: 'It is sunny.',
      },
      {
        type: 'response.completed',
        sequenceNumber: 5,
        response: {
          model: 'm',
          output: [{ type: 'function_call' }],
          usage: { inputTokens: 1, outputTokens: 7, totalTokens: 8 },
        },
      },
    ])

    const adapter = createAdapter()
    const chunks: Array<AdapterYieldChunk> = []
    for await (const c of chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'What is the weather in Berlin?' }],
      tools: [weatherTool],
    })) {
      chunks.push(c)
    }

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

  it('surfaces response.failed with a RUN_ERROR carrying the error message + code', async () => {
    setupMockSdkClient([
      {
        type: 'response.created',
        sequenceNumber: 0,
        response: { model: 'm', output: [] },
      },
      {
        type: 'response.failed',
        sequenceNumber: 1,
        response: {
          model: 'm',
          output: [],
          error: { message: 'kaboom', code: 'server_error' },
        },
      },
    ])
    const adapter = createAdapter()
    const chunks: Array<AdapterYieldChunk> = []
    for await (const c of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini' as any,
      messages: [{ role: 'user', content: 'hi' }],
      logger: testLogger,
    })) {
      chunks.push(c)
    }
    const err = chunks.find((c) => c.type === 'RUN_ERROR') as any
    expect(err).toBeDefined()
    expect(err.error.message).toBe('kaboom')
    expect(err.error.code).toBe('server_error')
    // The provider's structured error body is forwarded as rawEvent for
    // in-band response.failed events (see responses-text adapter).
    expect(err.rawEvent).toEqual({ message: 'kaboom', code: 'server_error' })
    // RUN_ERROR is terminal — no synthetic RUN_FINISHED should follow.
    expect(chunks.find((c) => c.type === 'RUN_FINISHED')).toBeUndefined()
  })

  it("forwards the SDK error's `.error` body as RUN_ERROR.rawEvent on outer catch", async () => {
    const providerBody = {
      message: 'Provider returned error',
      code: 502,
      metadata: { provider_name: 'openai', raw: 'overloaded' },
    }
    mockSend = vi.fn().mockRejectedValue(
      Object.assign(new Error('OpenRouter error'), {
        error: providerBody,
      }),
    )

    const adapter = createAdapter()
    const chunks: Array<AdapterYieldChunk> = []
    for await (const c of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini' as any,
      messages: [{ role: 'user', content: 'hi' }],
      logger: testLogger,
    })) {
      chunks.push(c)
    }

    const runError = chunks.find((c) => c.type === 'RUN_ERROR')
    expect(runError).toBeDefined()
    if (runError?.type === 'RUN_ERROR') {
      expect(runError.rawEvent).toEqual(providerBody)
    }
  })

  it('stringifies non-string error.code on top-level error events', async () => {
    setupMockSdkClient([
      {
        type: 'response.created',
        sequenceNumber: 0,
        response: { model: 'm', output: [] },
      },
      {
        type: 'error',
        sequenceNumber: 1,
        message: 'rate limit',
        code: 429,
        param: null,
      },
    ])
    const adapter = createAdapter()
    const chunks: Array<AdapterYieldChunk> = []
    for await (const c of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini' as any,
      messages: [{ role: 'user', content: 'hi' }],
      logger: testLogger,
    })) {
      chunks.push(c)
    }
    const err = chunks.find((c) => c.type === 'RUN_ERROR') as any
    expect(err).toBeDefined()
    expect(err.error.code).toBe('429')
  })

  it('drops object-shaped error.code rather than shipping "[object Object]"', async () => {
    setupMockSdkClient([
      {
        type: 'response.created',
        sequenceNumber: 0,
        response: { model: 'm', output: [] },
      },
      {
        type: 'response.failed',
        sequenceNumber: 1,
        response: {
          model: 'm',
          output: [],
          error: { message: 'malformed', code: { nested: 'oops' } as any },
        },
      },
    ])
    const adapter = createAdapter()
    const chunks: Array<AdapterYieldChunk> = []
    for await (const c of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini' as any,
      messages: [{ role: 'user', content: 'hi' }],
      logger: testLogger,
    })) {
      chunks.push(c)
    }
    const err = chunks.find((c) => c.type === 'RUN_ERROR') as any
    expect(err).toBeDefined()
    expect(err.message).toBe('malformed')
    // Object-shaped code must fall through to undefined rather than being
    // stringified as "[object Object]" — the typeof narrowing matches
    // normalizeCode's contract in toRunErrorPayload.
    expect(err.code).toBeUndefined()
    expect(err.error.code).toBeUndefined()
  })

  it('stringifies non-string error.code on response.failed events', async () => {
    setupMockSdkClient([
      {
        type: 'response.created',
        sequenceNumber: 0,
        response: { model: 'm', output: [] },
      },
      {
        type: 'response.failed',
        sequenceNumber: 1,
        response: {
          model: 'm',
          output: [],
          error: { message: 'upstream auth failed', code: 401 },
        },
      },
    ])
    const adapter = createAdapter()
    const chunks: Array<AdapterYieldChunk> = []
    for await (const c of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini' as any,
      messages: [{ role: 'user', content: 'hi' }],
      logger: testLogger,
    })) {
      chunks.push(c)
    }
    const err = chunks.find((c) => c.type === 'RUN_ERROR') as any
    expect(err).toBeDefined()
    expect(err.message).toBe('upstream auth failed')
    // Provider code must survive as a string so `toRunErrorPayload`'s
    // string-only `code` filter doesn't drop it on the way through.
    expect(err.code).toBe('401')
    expect(err.error.code).toBe('401')
  })

  it('does not emit further lifecycle events after a top-level error event', async () => {
    setupMockSdkClient([
      {
        type: 'response.created',
        sequenceNumber: 0,
        response: { model: 'm', output: [] },
      },
      {
        type: 'response.output_item.added',
        sequenceNumber: 1,
        outputIndex: 0,
        item: { type: 'message', id: 'msg_1', role: 'assistant' },
      },
      {
        type: 'response.output_text.delta',
        sequenceNumber: 2,
        itemId: 'msg_1',
        outputIndex: 0,
        contentIndex: 0,
        delta: 'partial ',
      },
      // Top-level error mid-stream — terminal.
      {
        type: 'error',
        sequenceNumber: 3,
        message: 'rate limit',
        code: 429,
        param: null,
      },
      // The adapter MUST NOT process anything after the error event;
      // these chunks would otherwise yield TEXT_MESSAGE_CONTENT / END
      // events past the terminal RUN_ERROR.
      {
        type: 'response.output_text.delta',
        sequenceNumber: 4,
        itemId: 'msg_1',
        outputIndex: 0,
        contentIndex: 0,
        delta: 'after-error',
      },
      {
        type: 'response.output_text.done',
        sequenceNumber: 5,
        itemId: 'msg_1',
        outputIndex: 0,
        contentIndex: 0,
        text: 'partial after-error',
      },
    ])
    const adapter = createAdapter()
    const chunks: Array<AdapterYieldChunk> = []
    for await (const c of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini' as any,
      messages: [{ role: 'user', content: 'hi' }],
      logger: testLogger,
    })) {
      chunks.push(c)
    }

    const errIndex = chunks.findIndex((c) => c.type === 'RUN_ERROR')
    expect(errIndex).toBeGreaterThanOrEqual(0)
    // No content/lifecycle events emitted after RUN_ERROR.
    const post = chunks.slice(errIndex + 1)
    expect(post).toEqual([])
    // The first delta's content reached the consumer; the second did not.
    const allContent = chunks
      .filter((c) => c.type === 'TEXT_MESSAGE_CONTENT')
      .map((c: any) => c.delta)
      .join('')
    expect(allContent).toBe('partial ')
    expect(allContent).not.toContain('after-error')
  })

  it('emits REASONING_MESSAGE_CONTENT for reasoning_text.delta', async () => {
    setupMockSdkClient([
      {
        type: 'response.created',
        sequenceNumber: 0,
        response: { model: 'm', output: [] },
      },
      {
        type: 'response.reasoning_text.delta',
        sequenceNumber: 1,
        delta: 'Let me think.',
      },
      {
        type: 'response.output_text.delta',
        sequenceNumber: 2,
        delta: 'Done.',
      },
      {
        type: 'response.completed',
        sequenceNumber: 3,
        response: {
          model: 'm',
          output: [],
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        },
      },
    ])
    const adapter = createAdapter()
    const chunks: Array<AdapterYieldChunk> = []
    for await (const c of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini' as any,
      messages: [{ role: 'user', content: 'think' }],
      logger: testLogger,
    })) {
      chunks.push(c)
    }

    const reasoning = chunks.find((c) => c.type === 'REASONING_MESSAGE_CONTENT')
    expect(reasoning).toBeDefined()
    if (reasoning?.type === 'REASONING_MESSAGE_CONTENT') {
      expect(reasoning.delta).toBe('Let me think.')
    }
  })
})

describe('OpenRouter responses adapter — structured output', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('preserves null values in structured output (does not strip nulls)', async () => {
    // Non-streaming Responses API result with a `null` field in the parsed
    // JSON. The base default `transformStructuredOutput` would convert
    // nulls to undefined; the OpenRouter override must keep them intact
    // so consumers that discriminate "field present but null" from
    // "field absent" see the null sentinel the upstream returned.
    setupMockSdkClient([], {
      id: 'resp_1',
      model: 'openai/gpt-4o-mini',
      output: [
        {
          type: 'message',
          id: 'msg_1',
          role: 'assistant',
          content: [
            {
              type: 'output_text',
              text: JSON.stringify({
                name: 'Alice',
                age: 30,
                nickname: null,
              }),
            },
          ],
        },
      ],
      usage: { inputTokens: 5, outputTokens: 2, totalTokens: 7 },
    })

    const adapter = createAdapter()
    const result = await adapter.structuredOutput({
      chatOptions: {
        threadId: 'thread-1',
        model: 'openai/gpt-4o-mini' as any,
        messages: [{ role: 'user', content: 'profile?' }],
        logger: testLogger,
      },
      outputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          age: { type: 'number' },
          nickname: { type: ['string', 'null'] },
        },
        required: ['name', 'age', 'nickname'],
      },
    })

    expect(result.data).toEqual({
      name: 'Alice',
      age: 30,
      nickname: null,
    })
    // Critical: nickname should be `null`, not `undefined`.
    expect((result.data as any).nickname).toBeNull()
  })

  it('forwards response.usage tokens and cost on structuredOutput (#1076)', async () => {
    // Regression: non-stream structuredOutput dropped Responses usage/cost,
    // so consumers never saw TokenUsage after outputSchema finalization.
    setupMockSdkClient([], {
      output: [
        {
          type: 'message',
          content: [
            {
              type: 'output_text',
              text: JSON.stringify({ title: 'Hello' }),
            },
          ],
        },
      ],
      usage: {
        inputTokens: 10,
        outputTokens: 3,
        totalTokens: 13,
        cost: 0.0011,
        costDetails: { upstreamInferenceCost: 0.0009 },
      },
    })

    const adapter = createAdapter()
    const result = await adapter.structuredOutput({
      chatOptions: {
        threadId: 'thread-1',
        model: 'openai/gpt-4o-mini' as any,
        messages: [{ role: 'user', content: 'title?' }],
        logger: testLogger,
      },
      outputSchema: {
        type: 'object',
        properties: { title: { type: 'string' } },
        required: ['title'],
      },
    })

    expect(result.data).toEqual({ title: 'Hello' })
    expect(result.usage).toEqual({
      promptTokens: 10,
      completionTokens: 3,
      totalTokens: 13,
      cost: 0.0011,
      costDetails: { upstreamCost: 0.0009 },
    })
  })

  it('forwards cost-only usage on structuredOutput (no token fields)', async () => {
    // Regression: hasUsage used to require input/output/total tokens, so a
    // usage object with only OpenRouter cost was dropped entirely.
    setupMockSdkClient([], {
      output: [
        {
          type: 'message',
          content: [
            {
              type: 'output_text',
              text: JSON.stringify({ title: 'Hello' }),
            },
          ],
        },
      ],
      usage: {
        cost: 0.0025,
        costDetails: { upstreamInferenceCost: 0.002 },
      },
    })

    const adapter = createAdapter()
    const result = await adapter.structuredOutput({
      chatOptions: {
        threadId: 'thread-1',
        model: 'openai/gpt-4o-mini' as any,
        messages: [{ role: 'user', content: 'title?' }],
        logger: testLogger,
      },
      outputSchema: {
        type: 'object',
        properties: { title: { type: 'string' } },
        required: ['title'],
      },
    })

    expect(result.data).toEqual({ title: 'Hello' })
    expect(result.usage).toEqual({
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      cost: 0.0025,
      costDetails: { upstreamCost: 0.002 },
    })
  })
})

describe('OpenRouter responses adapter — SDK constructor wiring', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    lastOpenRouterConfig = undefined
  })

  it('forwards app-attribution headers (httpReferer, appTitle) to the SDK constructor', () => {
    void createOpenRouterResponsesText('openai/gpt-4o-mini', 'test-key', {
      httpReferer: 'https://app.example.com',
      appTitle: 'TestApp',
    } as any)
    expect(lastOpenRouterConfig).toBeDefined()
    expect(lastOpenRouterConfig.apiKey).toBe('test-key')
    expect(lastOpenRouterConfig.httpReferer).toBe('https://app.example.com')
    expect(lastOpenRouterConfig.appTitle).toBe('TestApp')
  })

  it('propagates the abort signal to the SDK call', async () => {
    setupMockSdkClient([
      {
        type: 'response.completed',
        sequenceNumber: 1,
        response: {
          model: 'm',
          output: [],
          usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        },
      },
    ])
    const adapter = createAdapter()
    const controller = new AbortController()
    for await (const _ of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini' as any,
      messages: [{ role: 'user', content: 'hi' }],
      logger: testLogger,
      request: { signal: controller.signal } as any,
    })) {
      // consume
    }
    const [, options] = mockSend.mock.calls[0]!
    expect(options.signal).toBe(controller.signal)
  })

  it('forwards caller-supplied request headers to the SDK call', async () => {
    setupMockSdkClient([
      {
        type: 'response.completed',
        sequenceNumber: 1,
        response: {
          model: 'm',
          output: [],
          usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
        },
      },
    ])
    const adapter = createAdapter()
    const headers = { 'X-Trace-Id': 'trace-r1' }
    for await (const _ of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini' as any,
      messages: [{ role: 'user', content: 'hi' }],
      logger: testLogger,
      request: { headers } as any,
    })) {
      // consume
    }
    const [, options] = mockSend.mock.calls[0]!
    expect(options.headers).toEqual(headers)
  })
})

describe('OpenRouter responses adapter — cost tracking', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const runFinishedFor = async (usage: Record<string, unknown>) => {
    setupMockSdkClient([
      {
        type: 'response.completed',
        sequenceNumber: 1,
        response: {
          model: 'openai/gpt-4o-mini',
          output: [],
          usage,
        },
      },
    ])
    const adapter = createAdapter()
    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini' as any,
      messages: [{ role: 'user', content: 'hi' }],
      logger: testLogger,
    })) {
      chunks.push(chunk)
    }
    return chunks.find((c) => c.type === 'RUN_FINISHED')
  }

  it('forwards cost and costDetails from response.completed usage', async () => {
    // Responses UsageCostDetails uses input/output cost (not the chat
    // prompt/completions shape) per @openrouter/sdk@0.12.35.
    const runFinishedChunk = await runFinishedFor({
      inputTokens: 5,
      outputTokens: 2,
      totalTokens: 7,
      cost: 0.0042,
      costDetails: {
        upstreamInferenceCost: 0.0038,
        upstreamInferenceInputCost: 0.0012,
        upstreamInferenceOutputCost: 0.0026,
      },
    })
    expect(runFinishedChunk).toMatchObject({
      type: 'RUN_FINISHED',
      usage: {
        promptTokens: 5,
        completionTokens: 2,
        totalTokens: 7,
        cost: 0.0042,
        costDetails: {
          upstreamCost: 0.0038,
          upstreamInputCost: 0.0012,
          upstreamOutputCost: 0.0026,
        },
      },
    })
  })

  it('omits cost when the provider does not report it', async () => {
    const runFinishedChunk = await runFinishedFor({
      inputTokens: 5,
      outputTokens: 2,
      totalTokens: 7,
    })
    expect(runFinishedChunk?.type).toBe('RUN_FINISHED')
    if (runFinishedChunk?.type === 'RUN_FINISHED') {
      expect(runFinishedChunk.usage).not.toHaveProperty('cost')
      expect(runFinishedChunk.usage).not.toHaveProperty('costDetails')
    }
  })

  // The SDK surfaces wire shapes it can't parse as { isUnknown, raw } events,
  // where usage stays in raw snake_case. costDetails keys must still normalize
  // to canonical camelCase so this fallback path matches the SDK-parsed path.
  it('normalizes cost details from a raw (UNKNOWN) response.completed event', async () => {
    setupMockSdkClient([
      {
        isUnknown: true,
        raw: {
          type: 'response.completed',
          sequence_number: 1,
          response: {
            model: 'openai/gpt-4o-mini',
            output: [],
            usage: {
              input_tokens: 11,
              output_tokens: 3,
              total_tokens: 14,
              cost: 0.0042,
              cost_details: {
                upstream_inference_cost: 0.0038,
                upstream_inference_input_cost: 0.0012,
                upstream_inference_output_cost: 0.0026,
              },
            },
          },
        },
      },
    ])
    const adapter = createAdapter()
    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini' as any,
      messages: [{ role: 'user', content: 'hi' }],
      logger: testLogger,
    })) {
      chunks.push(chunk)
    }
    const runFinishedChunk = chunks.find((c) => c.type === 'RUN_FINISHED')
    expect(runFinishedChunk).toMatchObject({
      type: 'RUN_FINISHED',
      usage: {
        promptTokens: 11,
        completionTokens: 3,
        totalTokens: 14,
        cost: 0.0042,
        costDetails: {
          upstreamCost: 0.0038,
          upstreamInputCost: 0.0012,
          upstreamOutputCost: 0.0026,
        },
      },
    })
  })
})

describe('OpenRouter responses adapter — stream fields', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const completed = {
    type: 'response.completed',
    sequenceNumber: 9,
    response: {
      model: 'm',
      output: [],
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    },
  }

  const collectStream = async (events: Array<Record<string, unknown>>) => {
    setupMockSdkClient(events)
    const adapter = createAdapter()
    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of adapter.chatStream({
      threadId: 'thread-1',
      model: adapter.model,
      messages: [{ role: 'user', content: 'hi' }],
      logger: testLogger,
    })) {
      chunks.push(chunk)
    }
    return chunks
  }

  it.each([
    {
      shape: 'parsed',
      event: {
        type: 'response.completed',
        sequenceNumber: 1,
        response: {
          model: 'm',
          output: [],
          usage: {
            inputTokens: 100,
            inputTokensDetails: { cachedTokens: 40 },
            outputTokens: 50,
            totalTokens: 150,
          },
        },
      },
    },
    {
      shape: 'raw (UNKNOWN)',
      event: {
        isUnknown: true,
        raw: {
          type: 'response.completed',
          sequence_number: 1,
          response: {
            model: 'm',
            output: [],
            usage: {
              input_tokens: 100,
              input_tokens_details: { cached_tokens: 40 },
              output_tokens: 50,
              total_tokens: 150,
            },
          },
        },
      },
    },
  ])('reads cached input tokens from a $shape event', async ({ event }) => {
    const chunks = await collectStream([event])
    expect(chunks.find((c) => c.type === 'RUN_FINISHED')).toMatchObject({
      usage: {
        promptTokens: 100,
        completionTokens: 50,
        totalTokens: 150,
        promptTokensDetails: { cachedTokens: 40 },
      },
    })
  })

  it('reads a function call from an output item the SDK could not parse', async () => {
    const chunks = await collectStream([
      {
        type: 'response.output_item.done',
        sequenceNumber: 1,
        outputIndex: 0,
        item: {
          type: 'UNKNOWN',
          isUnknown: true,
          raw: {
            type: 'function_call',
            id: 'item_1',
            call_id: 'call_abc',
            name: 'lookup_weather',
            arguments: '{"location":"Berlin"}',
          },
        },
      },
      completed,
    ])
    expect(chunks.find((c) => c.type === 'TOOL_CALL_START')).toMatchObject({
      toolCallId: 'call_abc',
      toolCallName: 'lookup_weather',
    })
    expect(chunks.find((c) => c.type === 'TOOL_CALL_END')).toMatchObject({
      toolCallId: 'call_abc',
      input: { location: 'Berlin' },
    })
  })

  it('reads structured output from a message item the SDK could not parse', async () => {
    setupMockSdkClient([], {
      id: 'resp_1',
      model: 'm',
      output: [
        {
          type: 'UNKNOWN',
          isUnknown: true,
          raw: {
            type: 'message',
            id: 'msg_1',
            role: 'assistant',
            content: [{ type: 'output_text', text: '{"ok":true}' }],
          },
        },
      ],
    })
    const adapter = createAdapter()
    const result = await adapter.structuredOutput({
      chatOptions: {
        threadId: 'thread-1',
        model: adapter.model,
        messages: [{ role: 'user', content: 'ok?' }],
        logger: testLogger,
      },
      outputSchema: { type: 'object' },
    })
    expect(result.data).toEqual({ ok: true })
  })

  it('keeps the function call namespace on the stream and on replay', async () => {
    const chunks = await collectStream([
      {
        type: 'response.output_item.added',
        sequenceNumber: 1,
        outputIndex: 0,
        item: {
          type: 'function_call',
          id: 'item_1',
          callId: 'call_abc',
          name: 'search_docs',
          namespace: 'docs',
          arguments: '',
        },
      },
      completed,
    ])
    expect(chunks.find((c) => c.type === 'TOOL_CALL_START')).toMatchObject({
      metadata: { itemId: 'item_1', namespace: 'docs' },
    })

    setupMockSdkClient([completed])
    const adapter = createAdapter()
    for await (const _ of adapter.chatStream({
      threadId: 'thread-1',
      model: adapter.model,
      messages: [
        {
          role: 'assistant',
          content: null,
          toolCalls: [
            {
              id: 'call_abc',
              type: 'function',
              function: { name: 'search_docs', arguments: '{}' },
              metadata: { itemId: 'item_1', namespace: 'docs' },
            },
          ],
        },
        { role: 'tool', toolCallId: 'call_abc', content: 'ok' },
      ],
      logger: testLogger,
    })) {
      // consume
    }
    const { input } = mockSend.mock.calls[0]![0].responsesRequest
    expect(input).toContainEqual(
      expect.objectContaining({
        type: 'function_call',
        name: 'search_docs',
        namespace: 'docs',
      }),
    )
  })
})

describe('OpenRouter responses tool input normalizer — own keys', () => {
  it('strips the widened null of a property named __proto__', () => {
    const normalize = createToolInputNormalizer([
      {
        name: 'inspect',
        description: 'Inspect',
        inputSchema: JSON.parse(
          '{"type":"object","properties":{"__proto__":{"type":"string"},"keep":{"type":["string","null"]}},"required":["keep"]}',
        ),
      },
    ])
    expect(
      JSON.stringify(
        normalize('inspect', JSON.parse('{"__proto__":null,"keep":null}')),
      ),
    ).toBe('{"keep":null}')
  })
})

describe('OpenRouter responses adapter — usage on errors', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const wireUsage = {
    inputTokens: 10,
    inputTokensDetails: { cachedTokens: 0 },
    outputTokens: 50,
    outputTokensDetails: { reasoningTokens: 42 },
    totalTokens: 60,
    cost: 0.002,
    isByok: true,
  }
  const expectedUsage = {
    promptTokens: 10,
    completionTokens: 50,
    totalTokens: 60,
    completionTokensDetails: { reasoningTokens: 42 },
    cost: 0.002,
    providerUsageDetails: { isByok: true },
  }
  const structuredOptions = {
    chatOptions: {
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini' as any,
      messages: [{ role: 'user' as const, content: 'Return an answer.' }],
      logger: testLogger,
    },
    outputSchema: {
      type: 'object',
      properties: { answer: { type: 'string' } },
      required: ['answer'],
    },
  }

  const collect = async (iterable: AsyncIterable<AdapterYieldChunk>) => {
    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of iterable) chunks.push(chunk)
    return chunks
  }
  const chatChunks = () =>
    collect(
      createAdapter().chatStream({
        threadId: 'thread-1',
        model: 'openai/gpt-4o-mini' as any,
        messages: [{ role: 'user', content: 'hi' }],
        logger: testLogger,
      }),
    )
  const terminalEvent = (
    type: 'response.incomplete' | 'response.failed',
  ): Record<string, unknown> => ({
    type,
    sequenceNumber: 1,
    response: {
      model: 'openai/gpt-4o-mini',
      output: [],
      ...(type === 'response.failed'
        ? { error: { code: 'server_error', message: 'boom' } }
        : { incompleteDetails: { reason: 'max_output_tokens' } }),
      usage: wireUsage,
    },
  })

  const failedWithErrorType = {
    known: {
      type: 'response.failed',
      sequenceNumber: 1,
      response: {
        model: 'openai/gpt-4o-mini',
        output: [],
        error: { code: 'server_error', message: 'boom' },
        errorType: 'provider_overloaded',
      },
    },
    unknown: {
      type: 'UNKNOWN',
      isUnknown: true,
      raw: {
        type: 'response.failed',
        response: {
          model: 'openai/gpt-4o-mini',
          output: [],
          error: { code: 'server_error', message: 'boom' },
          error_type: 'provider_overloaded',
        },
      },
    },
  }

  it.each(['known', 'unknown'] as const)(
    'chatStream sets errorType on the RUN_ERROR for a %s response.failed event',
    async (shape) => {
      setupMockSdkClient([failedWithErrorType[shape]])
      const chunks = await chatChunks()
      expect(chunks.at(-1)).toMatchObject({
        type: 'RUN_ERROR',
        code: 'server_error',
        errorType: 'provider_overloaded',
      })
    },
  )

  it.each(['known', 'unknown'] as const)(
    'structuredOutputStream sets errorType on the RUN_ERROR for a %s response.failed event',
    async (shape) => {
      setupMockSdkClient([failedWithErrorType[shape]])
      const chunks = await collect(
        createAdapter().structuredOutputStream(structuredOptions),
      )
      expect(chunks.at(-1)).toMatchObject({
        type: 'RUN_ERROR',
        code: 'server_error',
        errorType: 'provider_overloaded',
      })
    },
  )

  it('chatStream finishes a max_output_tokens response.incomplete with length and usage', async () => {
    setupMockSdkClient([terminalEvent('response.incomplete')])
    const chunks = await chatChunks()
    expect(chunks.filter((c) => c.type === 'RUN_ERROR')).toHaveLength(0)
    expect(chunks.at(-1)).toMatchObject({
      type: 'RUN_FINISHED',
      finishReason: 'length',
      usage: expectedUsage,
    })
  })

  it('chatStream reports usage on the RUN_ERROR for response.failed', async () => {
    setupMockSdkClient([terminalEvent('response.failed')])
    const chunks = await chatChunks()
    const terminal = chunks.at(-1)
    expect(terminal?.type).toBe('RUN_ERROR')
    expect(terminal).toMatchObject({ usage: expectedUsage })
  })

  it('recovers terminal-only text and finishes with length on a max_output_tokens response.incomplete', async () => {
    setupMockSdkClient([
      {
        type: 'response.incomplete',
        sequenceNumber: 1,
        response: {
          id: 'resp_1',
          model: 'openai/gpt-4o-mini',
          status: 'incomplete',
          incompleteDetails: { reason: 'max_output_tokens' },
          output: [
            {
              id: 'msg_1',
              type: 'message',
              role: 'assistant',
              status: 'incomplete',
              content: [
                {
                  type: 'output_text',
                  text: 'A partial answer',
                  annotations: [],
                },
              ],
            },
          ],
          usage: wireUsage,
        },
      },
    ])
    const chunks = await chatChunks()
    expect(chunks.filter((c) => c.type === 'RUN_ERROR')).toHaveLength(0)
    const text = chunks.filter((c) => c.type.startsWith('TEXT_MESSAGE_'))
    expect(text.map((c) => c.type)).toEqual([
      'TEXT_MESSAGE_START',
      'TEXT_MESSAGE_CONTENT',
      'TEXT_MESSAGE_END',
    ])
    expect(text[1]).toMatchObject({
      delta: 'A partial answer',
      content: 'A partial answer',
    })
    expect(chunks.at(-1)).toMatchObject({
      type: 'RUN_FINISHED',
      finishReason: 'length',
      usage: expectedUsage,
    })
  })

  it('does not repeat text that was already streamed when the response hits max_output_tokens', async () => {
    setupMockSdkClient([
      {
        type: 'response.output_text.delta',
        sequenceNumber: 1,
        delta: 'A partial answer',
      },
      {
        type: 'response.incomplete',
        sequenceNumber: 2,
        response: {
          model: 'openai/gpt-4o-mini',
          incompleteDetails: { reason: 'max_output_tokens' },
          output: [
            {
              type: 'message',
              content: [{ type: 'output_text', text: 'A partial answer' }],
            },
          ],
          usage: wireUsage,
        },
      },
    ])
    const chunks = await chatChunks()
    const content = chunks.filter((c) => c.type === 'TEXT_MESSAGE_CONTENT')
    expect(content).toHaveLength(1)
    expect(content[0]).toMatchObject({ delta: 'A partial answer' })
    expect(chunks.at(-1)).toMatchObject({
      type: 'RUN_FINISHED',
      finishReason: 'length',
      usage: expectedUsage,
    })
  })

  it('finishes a content_filter response.incomplete with finishReason content_filter', async () => {
    setupMockSdkClient([
      {
        type: 'response.incomplete',
        sequenceNumber: 1,
        response: {
          model: 'openai/gpt-4o-mini',
          incompleteDetails: { reason: 'content_filter' },
          output: [],
          usage: wireUsage,
        },
      },
    ])
    const chunks = await chatChunks()
    expect(chunks.filter((c) => c.type === 'RUN_ERROR')).toHaveLength(0)
    expect(chunks.at(-1)).toMatchObject({
      type: 'RUN_FINISHED',
      finishReason: 'content_filter',
      usage: expectedUsage,
    })
  })

  it('keeps RUN_ERROR when response.incomplete has an unknown reason', async () => {
    setupMockSdkClient([
      {
        type: 'response.incomplete',
        sequenceNumber: 1,
        response: {
          model: 'openai/gpt-4o-mini',
          incompleteDetails: { reason: 'max_messages' },
          output: [],
          usage: wireUsage,
        },
      },
    ])
    const chunks = await chatChunks()
    expect(chunks.at(-1)).toMatchObject({
      type: 'RUN_ERROR',
      message: 'max_messages',
      code: 'incomplete',
      usage: expectedUsage,
    })
    expect(chunks.find((c) => c.type === 'RUN_FINISHED')).toBeUndefined()
  })

  it.each(['response.incomplete', 'response.failed'] as const)(
    'structuredOutputStream reports usage on the RUN_ERROR for %s',
    async (type) => {
      setupMockSdkClient([terminalEvent(type)])
      const chunks = await collect(
        createAdapter().structuredOutputStream(structuredOptions),
      )
      const terminal = chunks.at(-1)
      expect(terminal?.type).toBe('RUN_ERROR')
      expect(terminal).toMatchObject({ usage: expectedUsage })
    },
  )

  it.each([
    ['empty', '', 'empty-response'],
    ['malformed', '{"answer":', 'parse-error'],
  ] as const)(
    'structuredOutputStream reports usage on the RUN_ERROR when %s',
    async (_label, text, code) => {
      setupMockSdkClient([
        ...(text
          ? [
              {
                type: 'response.output_text.delta',
                sequenceNumber: 1,
                itemId: 'msg_1',
                outputIndex: 0,
                contentIndex: 0,
                delta: text,
              },
            ]
          : []),
        {
          type: 'response.completed',
          sequenceNumber: 2,
          response: {
            model: 'openai/gpt-4o-mini',
            output: [],
            usage: wireUsage,
          },
        },
      ])
      const chunks = await collect(
        createAdapter().structuredOutputStream(structuredOptions),
      )
      const terminal = chunks.at(-1)
      expect(terminal).toMatchObject({
        type: 'RUN_ERROR',
        code,
        usage: expectedUsage,
      })
      expect(chunks.filter((c) => 'usage' in c)).toHaveLength(1)
    },
  )

  it('structuredOutputStream keeps the usage when the stream throws after response.completed', async () => {
    mockSend = vi.fn().mockResolvedValue({
      [Symbol.asyncIterator]() {
        let sent = false
        return {
          next() {
            if (sent) return Promise.resolve({ value: undefined, done: true })
            sent = true
            return Promise.resolve({
              value: {
                type: 'response.completed',
                sequenceNumber: 1,
                response: {
                  model: 'openai/gpt-4o-mini',
                  output: [],
                  usage: wireUsage,
                },
              },
              done: false,
            })
          },
          return() {
            return Promise.reject(new Error('body cancel failed'))
          },
        }
      },
    })
    const chunks = await collect(
      createAdapter().structuredOutputStream(structuredOptions),
    )
    const terminal = chunks.at(-1)
    expect(terminal?.type).toBe('RUN_ERROR')
    expect(terminal).toMatchObject({ usage: expectedUsage })
  })

  it.each([
    ['incomplete', '{"answer":', 'incomplete', /max_output_tokens/],
    ['empty', '', 'completed', /no content/],
    ['malformed', '{"answer":', 'completed', /Failed to parse/],
  ] as const)(
    'structuredOutput attaches the response usage to the error when %s',
    async (_label, text, status, message) => {
      setupMockSdkClient([], {
        status,
        ...(status === 'incomplete' && {
          incompleteDetails: { reason: 'max_output_tokens' },
        }),
        output: [
          {
            type: 'message',
            content: [{ type: 'output_text', text }],
          },
        ],
        usage: wireUsage,
      })
      const error = await createAdapter()
        .structuredOutput(structuredOptions)
        .then(
          () => undefined,
          (e: unknown) => e,
        )
      expect(error).toBeInstanceOf(Error)
      expect((error as Error).message).toMatch(message)
      expect(error).toMatchObject({ usage: expectedUsage })
    },
  )

  it('structuredOutput attaches the response usage to a refusal error', async () => {
    setupMockSdkClient([], {
      status: 'completed',
      output: [
        {
          type: 'message',
          content: [{ type: 'refusal', refusal: 'I cannot help with that.' }],
        },
      ],
      usage: wireUsage,
    })
    const error = await createAdapter()
      .structuredOutput(structuredOptions)
      .then(
        () => undefined,
        (e: unknown) => e,
      )
    expect(error).toMatchObject({ code: 'refusal', usage: expectedUsage })
  })

  it('maps reasoning tokens on a successful structuredOutput', async () => {
    setupMockSdkClient([], {
      status: 'completed',
      output: [
        {
          type: 'message',
          content: [{ type: 'output_text', text: '{"answer":"ok"}' }],
        },
      ],
      usage: wireUsage,
    })
    const result = await createAdapter().structuredOutput(structuredOptions)
    expect(result.usage).toMatchObject(expectedUsage)
  })

  it('maps reasoning tokens on a raw (UNKNOWN) response.completed event', async () => {
    setupMockSdkClient([
      {
        isUnknown: true,
        raw: {
          type: 'response.completed',
          sequence_number: 1,
          response: {
            model: 'openai/gpt-4o-mini',
            output: [],
            usage: {
              input_tokens: 10,
              output_tokens: 50,
              output_tokens_details: { reasoning_tokens: 0 },
              total_tokens: 60,
            },
          },
        },
      },
    ])
    const chunks = await chatChunks()
    expect(chunks.find((c) => c.type === 'RUN_FINISHED')).toMatchObject({
      usage: {
        promptTokens: 10,
        completionTokens: 50,
        totalTokens: 60,
        completionTokensDetails: { reasoningTokens: 0 },
      },
    })
  })

  it('chatStream maps reasoning tokens and omits usage the provider did not send', async () => {
    setupMockSdkClient([
      {
        type: 'response.completed',
        sequenceNumber: 1,
        response: { model: 'openai/gpt-4o-mini', output: [], usage: wireUsage },
      },
    ])
    const withUsage = (await chatChunks()).find(
      (c) => c.type === 'RUN_FINISHED',
    )
    expect(withUsage).toMatchObject({ usage: expectedUsage })

    setupMockSdkClient([
      {
        type: 'response.completed',
        sequenceNumber: 1,
        response: { model: 'openai/gpt-4o-mini', output: [] },
      },
    ])
    const withoutUsage = (await chatChunks()).find(
      (c) => c.type === 'RUN_FINISHED',
    )
    expect(withoutUsage?.type).toBe('RUN_FINISHED')
    expect(withoutUsage).not.toHaveProperty('usage')
  })
})

describe('OpenRouter responses adapter — refusal usage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const completed = {
    type: 'response.completed',
    sequenceNumber: 3,
    response: {
      model: 'openai/gpt-4o-mini',
      output: [],
      usage: {
        inputTokens: 10,
        outputTokens: 5,
        totalTokens: 15,
        cost: 0.001,
      },
    },
  }
  const collect = async (iterable: AsyncIterable<AdapterYieldChunk>) => {
    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of iterable) chunks.push(chunk)
    return chunks
  }

  it('chatStream reports the usage of response.completed on a refusal', async () => {
    setupMockSdkClient([
      {
        type: 'response.content_part.added',
        sequenceNumber: 1,
        outputIndex: 0,
        contentIndex: 0,
        itemId: 'msg_1',
        part: { type: 'refusal', refusal: 'I cannot help with that.' },
      },
      completed,
    ])

    const chunks = await collect(
      createAdapter().chatStream({
        threadId: 'thread-1',
        model: 'openai/gpt-4o-mini' as any,
        messages: [{ role: 'user', content: 'hi' }],
        logger: testLogger,
      }),
    )

    const terminals = chunks.filter(
      (c) => c.type === 'RUN_ERROR' || c.type === 'RUN_FINISHED',
    )
    expect(terminals).toHaveLength(1)
    expect(terminals[0]).toMatchObject({
      type: 'RUN_ERROR',
      code: 'refusal',
      message: 'I cannot help with that.',
      usage: { promptTokens: 10, completionTokens: 5, cost: 0.001 },
    })
  })

  it('structuredOutputStream reports the usage of response.completed on a refusal', async () => {
    setupMockSdkClient([
      { type: 'response.refusal.delta', sequenceNumber: 1, delta: 'I cannot ' },
      { type: 'response.refusal.delta', sequenceNumber: 2, delta: 'help.' },
      completed,
    ])

    const chunks = await collect(
      createAdapter().structuredOutputStream!({
        chatOptions: {
          threadId: 'thread-1',
          model: 'openai/gpt-4o-mini' as any,
          messages: [{ role: 'user', content: 'Return an answer.' }],
          logger: testLogger,
        },
        outputSchema: {
          type: 'object',
          properties: { answer: { type: 'string' } },
          required: ['answer'],
        },
      }),
    )

    const terminals = chunks.filter(
      (c) => c.type === 'RUN_ERROR' || c.type === 'RUN_FINISHED',
    )
    expect(terminals).toHaveLength(1)
    expect(terminals[0]).toMatchObject({
      type: 'RUN_ERROR',
      code: 'refusal',
      message: 'Model refused: I cannot help.',
      usage: { promptTokens: 10, completionTokens: 5, cost: 0.001 },
    })
  })
})

describe('OpenRouter responses adapter: streamed refusals', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const completed = {
    type: 'response.completed',
    sequenceNumber: 10,
    response: {
      id: 'resp-123',
      model: 'openai/gpt-4o-mini',
      status: 'completed',
      output: [],
      usage: {
        inputTokens: 11,
        outputTokens: 3,
        totalTokens: 14,
      },
    },
  }

  const collect = async (iterable: AsyncIterable<AdapterYieldChunk>) => {
    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of iterable) chunks.push(chunk)
    return chunks
  }

  const chatOptions = {
    threadId: 'thread-1',
    model: 'openai/gpt-4o-mini' as const,
    messages: [{ role: 'user' as const, content: 'Hello' }],
    logger: testLogger,
  }

  it.each([
    ['completes', undefined, 'I cannot help with that'],
    ['drops after the first words', 'throw', 'I cannot '],
    ['ends after the first words', 'return', 'I cannot '],
  ] as const)(
    'chatStream reports the words of a streamed refusal when the stream %s',
    async (_label, drops, message) => {
      const refusal = 'I cannot help with that'
      const ids = { itemId: 'msg_1', outputIndex: 0, contentIndex: 0 }
      mockSend = vi.fn().mockResolvedValue(
        (async function* () {
          yield {
            type: 'response.created',
            sequenceNumber: 0,
            response: { id: 'resp-123', model: 'openai/gpt-4o-mini' },
          }
          yield {
            type: 'response.content_part.added',
            sequenceNumber: 1,
            ...ids,
            part: { type: 'refusal', refusal: '' },
          }
          yield {
            type: 'response.refusal.delta',
            sequenceNumber: 2,
            ...ids,
            delta: 'I cannot ',
          }
          if (drops === 'throw') throw new Error('terminated')
          if (drops === 'return') return
          // Deltas of other parts do not mix with this refusal.
          for (const other of [{ outputIndex: 1 }, { contentIndex: 1 }]) {
            yield {
              type: 'response.refusal.delta',
              sequenceNumber: 3,
              ...ids,
              ...other,
              delta: 'Other.',
            }
          }
          yield {
            type: 'response.refusal.delta',
            sequenceNumber: 4,
            ...ids,
            delta: 'help with that',
          }
          yield {
            type: 'response.refusal.done',
            sequenceNumber: 5,
            ...ids,
            refusal,
          }
          yield {
            type: 'response.content_part.done',
            sequenceNumber: 6,
            ...ids,
            part: { type: 'refusal', refusal: '' },
          }
          yield completed
        })(),
      )

      const chunks = await collect(createAdapter().chatStream(chatOptions))
      const errors = chunks.filter((c) => c.type === 'RUN_ERROR')
      expect(errors).toHaveLength(1)
      expect(errors[0]).toMatchObject({
        message,
        code: 'refusal',
        ...(!drops && {
          usage: { promptTokens: 11, completionTokens: 3, totalTokens: 14 },
        }),
      })
      expect(chunks.map((c) => c.type)).not.toContain('RUN_FINISHED')
    },
  )

  it.each([
    ['no deltas', '', [], 'Final text.', 'Final text.'],
    ['different deltas', '', ['Draft ', 'text.'], 'Final text.', 'Final text.'],
    ['a part that opens with text', 'Draft', [], 'Final text.', 'Final text.'],
    ['an empty final text', '', ['Draft ', 'text.'], '', 'Draft text.'],
    ['deltas that repeat the opening text', 'Draft', ['Draft'], '', 'Draft'],
    ['truly empty refusal', '', [], '', 'Refused without explanation'],
  ] as const)(
    'chatStream reports the final text of a streamed refusal with %s',
    async (_label, opening, deltas, refusal, message) => {
      const ids = { itemId: 'msg_1', outputIndex: 0, contentIndex: 0 }
      setupMockSdkClient([
        {
          type: 'response.created',
          sequenceNumber: 0,
          response: { id: 'resp-123', model: 'openai/gpt-4o-mini' },
        },
        {
          type: 'response.content_part.added',
          sequenceNumber: 1,
          ...ids,
          part: { type: 'refusal', refusal: opening },
        },
        ...deltas.map((delta, idx) => ({
          type: 'response.refusal.delta',
          sequenceNumber: 2 + idx,
          ...ids,
          delta,
        })),
        {
          type: 'response.refusal.delta',
          sequenceNumber: 5,
          ...ids,
          outputIndex: 1,
          delta: 'Other.',
        },
        {
          type: 'response.refusal.done',
          sequenceNumber: 6,
          ...ids,
          refusal,
        },
        {
          type: 'response.refusal.done',
          sequenceNumber: 7,
          ...ids,
          outputIndex: 1,
          refusal: 'Other.',
        },
        {
          type: 'response.refusal.done',
          sequenceNumber: 8,
          ...ids,
          contentIndex: 1,
          refusal: 'Other.',
        },
        completed,
      ])

      const chunks = await collect(createAdapter().chatStream(chatOptions))
      const errors = chunks.filter((c) => c.type === 'RUN_ERROR')
      expect(errors).toHaveLength(1)
      expect(errors[0]).toMatchObject({ message, code: 'refusal' })
    },
  )

  it('chatStream keeps streamed deltas when content_part.added is omitted and content_part.done has empty refusal', async () => {
    const ids = { itemId: 'msg_1', outputIndex: 0, contentIndex: 0 }
    setupMockSdkClient([
      {
        type: 'response.created',
        sequenceNumber: 0,
        response: { id: 'resp-123', model: 'openai/gpt-4o-mini' },
      },
      {
        type: 'response.refusal.delta',
        sequenceNumber: 1,
        ...ids,
        delta: 'Cannot ',
      },
      {
        type: 'response.refusal.delta',
        sequenceNumber: 2,
        ...ids,
        delta: 'comply.',
      },
      {
        type: 'response.content_part.done',
        sequenceNumber: 3,
        ...ids,
        part: { type: 'refusal', refusal: '' },
      },
      completed,
    ])

    const chunks = await collect(createAdapter().chatStream(chatOptions))
    const errors = chunks.filter((c) => c.type === 'RUN_ERROR')
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({
      message: 'Cannot comply.',
      code: 'refusal',
      usage: { promptTokens: 11, completionTokens: 3, totalTokens: 14 },
    })
  })

  it.each([
    {
      label: 'partial delta followed by full content_part.done',
      beforeDone: [
        {
          type: 'response.refusal.delta',
          sequenceNumber: 1,
          itemId: 'msg_1',
          outputIndex: 0,
          contentIndex: 0,
          delta: 'No',
        },
      ],
      expected: 'No thanks.',
    },
    {
      label: 'empty refusal.done followed by full content_part.done',
      beforeDone: [
        {
          type: 'response.refusal.done',
          sequenceNumber: 1,
          itemId: 'msg_1',
          outputIndex: 0,
          contentIndex: 0,
          refusal: '',
        },
      ],
      expected: 'No thanks.',
    },
    {
      label:
        'partial delta + empty refusal.done followed by full content_part.done',
      beforeDone: [
        {
          type: 'response.refusal.delta',
          sequenceNumber: 1,
          itemId: 'msg_1',
          outputIndex: 0,
          contentIndex: 0,
          delta: 'No',
        },
        {
          type: 'response.refusal.done',
          sequenceNumber: 2,
          itemId: 'msg_1',
          outputIndex: 0,
          contentIndex: 0,
          refusal: '',
        },
      ],
      expected: 'No thanks.',
    },
    {
      label: 'non-empty refusal.done wins over conflicting content_part.done',
      beforeDone: [
        {
          type: 'response.refusal.delta',
          sequenceNumber: 1,
          itemId: 'msg_1',
          outputIndex: 0,
          contentIndex: 0,
          delta: 'No',
        },
        {
          type: 'response.refusal.done',
          sequenceNumber: 2,
          itemId: 'msg_1',
          outputIndex: 0,
          contentIndex: 0,
          refusal: 'Final refusal.',
        },
      ],
      expected: 'Final refusal.',
    },
  ])(
    'chatStream handles omitted content_part.added with populated content_part.done ($label)',
    async ({ beforeDone, expected }) => {
      const ids = { itemId: 'msg_1', outputIndex: 0, contentIndex: 0 }
      setupMockSdkClient([
        {
          type: 'response.created',
          sequenceNumber: 0,
          response: { id: 'resp-123', model: 'openai/gpt-4o-mini' },
        },
        ...beforeDone,
        {
          type: 'response.content_part.done',
          sequenceNumber: 3,
          ...ids,
          part: { type: 'refusal', refusal: 'No thanks.' },
        },
        completed,
      ])

      const chunks = await collect(createAdapter().chatStream(chatOptions))
      const errors = chunks.filter((c) => c.type === 'RUN_ERROR')
      expect(errors).toHaveLength(1)
      expect(errors[0]).toMatchObject({
        message: expected,
        code: 'refusal',
        usage: { promptTokens: 11, completionTokens: 3, totalTokens: 14 },
      })
    },
  )

  it('chatStream reports response.refusal.done without content_part.added and handles snake_case fallback events', async () => {
    setupMockSdkClient([
      {
        type: 'response.created',
        sequenceNumber: 0,
        response: { id: 'resp-123', model: 'openai/gpt-4o-mini' },
      },
      {
        type: 'UNKNOWN',
        isUnknown: true,
        raw: {
          type: 'response.refusal.done',
          item_id: 'msg_1',
          output_index: 0,
          content_index: 0,
          refusal: 'Disallowed request.',
        },
      },
      completed,
    ])

    const chunks = await collect(createAdapter().chatStream(chatOptions))
    const errors = chunks.filter((c) => c.type === 'RUN_ERROR')
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({
      message: 'Disallowed request.',
      code: 'refusal',
    })
  })

  it.each([
    [
      'an unsupported part',
      { type: 'output_audio' },
      'Unsupported response content_part type: output_audio',
    ],
    ['a complete refusal', { type: 'refusal', refusal: 'First.' }, 'First.'],
  ] as const)(
    'chatStream keeps the error of %s when a later refusal streams',
    async (_label, part, message) => {
      const first = { itemId: 'msg_1', outputIndex: 0, contentIndex: 0 }
      const second = { ...first, contentIndex: 1 }
      setupMockSdkClient([
        {
          type: 'response.created',
          sequenceNumber: 0,
          response: { id: 'resp-123', model: 'openai/gpt-4o-mini' },
        },
        {
          type: 'response.content_part.added',
          sequenceNumber: 1,
          ...first,
          part,
        },
        {
          type: 'response.content_part.added',
          sequenceNumber: 2,
          ...second,
          part: { type: 'refusal', refusal: '' },
        },
        {
          type: 'response.refusal.delta',
          sequenceNumber: 3,
          ...second,
          delta: 'Second.',
        },
        completed,
      ])

      const chunks = await collect(createAdapter().chatStream(chatOptions))
      expect(chunks.at(-1)).toMatchObject({ type: 'RUN_ERROR', message })
    },
  )

  it.each([
    ['chatStream', 'No way.'],
    ['structuredOutputStream', 'Model refused: No way.'],
  ] as const)(
    '%s matches streamed refusal events by index when itemId rotates',
    async (method, message) => {
      const refusalEvent = (
        type: string,
        itemId: string,
        fields: Record<string, unknown>,
      ) => ({
        type: `response.${type}`,
        itemId,
        outputIndex: 0,
        contentIndex: 0,
        ...fields,
      })
      setupMockSdkClient([
        refusalEvent('content_part.added', 'msg_a', {
          part: { type: 'refusal', refusal: '' },
        }),
        refusalEvent('refusal.delta', 'msg_b', { delta: 'No ' }),
        refusalEvent('refusal.delta', 'msg_c', { delta: 'way' }),
        refusalEvent('refusal.done', 'msg_d', { refusal: 'No way.' }),
        completed,
      ])
      const adapter = createAdapter()
      const chunks = await collect(
        method === 'chatStream'
          ? adapter.chatStream(chatOptions)
          : adapter.structuredOutputStream!({
              chatOptions,
              outputSchema: { type: 'object', properties: {} },
            }),
      )
      const errors = chunks.filter((c) => c.type === 'RUN_ERROR')
      expect(errors).toHaveLength(1)
      expect(errors[0]).toMatchObject({ message, code: 'refusal' })
    },
  )

  const firstPart = { itemId: 'msg_1', outputIndex: 0, contentIndex: 0 }
  const secondPart = { ...firstPart, contentIndex: 1 }

  it.each([
    [
      'response.refusal.delta chunks',
      [
        { type: 'response.refusal.delta', ...firstPart, delta: 'cannot ' },
        { type: 'response.refusal.delta', ...firstPart, delta: 'do this' },
        completed,
      ],
      'Model refused: cannot do this',
    ],
    [
      'response.refusal.done without deltas',
      [
        { type: 'response.refusal.done', ...firstPart, refusal: 'final text' },
        completed,
      ],
      'Model refused: final text',
    ],
    [
      'multiple refusal parts with final override',
      [
        { ...firstPart, type: 'response.refusal.delta', delta: 'First. ' },
        { ...secondPart, type: 'response.refusal.delta', delta: 'Draft.' },
        { ...secondPart, type: 'response.refusal.done', refusal: 'Final.' },
        completed,
      ],
      'Model refused: First. Final.',
    ],
    [
      'deltas with empty response.refusal.done',
      [
        { type: 'response.refusal.delta', delta: 'draft text' },
        { type: 'response.refusal.delta' },
        { type: 'response.refusal.done', refusal: '' },
        completed,
      ],
      'Model refused: draft text',
    ],
    [
      'empty response.refusal.done without deltas',
      [{ type: 'response.refusal.done', ...firstPart, refusal: '' }, completed],
      'Model refused: ',
    ],
    [
      'delta followed by populated response.content_part.done',
      [
        { type: 'response.refusal.delta', ...firstPart, delta: 'No' },
        {
          type: 'response.content_part.done',
          ...firstPart,
          part: { type: 'refusal', refusal: 'No thanks.' },
        },
        completed,
      ],
      'Model refused: No thanks.',
    ],
    [
      'response.content_part.done alone',
      [
        {
          type: 'response.content_part.done',
          ...firstPart,
          part: { type: 'refusal', refusal: 'Only closing.' },
        },
        completed,
      ],
      'Model refused: Only closing.',
    ],
    [
      'response.refusal.done winning over conflicting response.content_part.done',
      [
        { type: 'response.refusal.done', ...firstPart, refusal: 'Final.' },
        {
          type: 'response.content_part.done',
          ...firstPart,
          part: { type: 'refusal', refusal: 'Conflict.' },
        },
        completed,
      ],
      'Model refused: Final.',
    ],
    [
      'empty response.refusal.done followed by populated response.content_part.done',
      [
        { type: 'response.refusal.delta', ...firstPart, delta: 'No' },
        { type: 'response.refusal.done', ...firstPart, refusal: '' },
        {
          type: 'response.content_part.done',
          ...firstPart,
          part: { type: 'refusal', refusal: 'No thanks.' },
        },
        completed,
      ],
      'Model refused: No thanks.',
    ],
  ] as const)(
    'structuredOutputStream reports refusal for %s',
    async (_label, events, message) => {
      setupMockSdkClient(events.map((e) => ({ ...e })))
      const chunks = await collect(
        createAdapter().structuredOutputStream!({
          chatOptions,
          outputSchema: {
            type: 'object',
            properties: { answer: { type: 'string' } },
            required: ['answer'],
          },
        }),
      )
      const errors = chunks.filter((c) => c.type === 'RUN_ERROR')
      expect(errors).toHaveLength(1)
      expect(errors[0]).toMatchObject({
        code: 'refusal',
        message,
        usage: { promptTokens: 11, completionTokens: 3, totalTokens: 14 },
      })
    },
  )

  it('structuredOutputStream reports empty-response when only empty content_part.done refusal arrives', async () => {
    setupMockSdkClient([
      {
        type: 'response.content_part.done',
        ...firstPart,
        part: { type: 'refusal', refusal: '' },
      },
      completed,
    ])
    const chunks = await collect(
      createAdapter().structuredOutputStream!({
        chatOptions,
        outputSchema: {
          type: 'object',
          properties: { answer: { type: 'string' } },
          required: ['answer'],
        },
      }),
    )
    const errors = chunks.filter((c) => c.type === 'RUN_ERROR')
    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({
      code: 'empty-response',
      usage: { promptTokens: 11, completionTokens: 3, totalTokens: 14 },
    })
  })
})
