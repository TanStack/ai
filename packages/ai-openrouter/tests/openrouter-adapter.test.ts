import { beforeEach, describe, expect, it, vi } from 'vitest'
import { EventType, StreamProcessor, chat } from '@tanstack/ai'
import { resolveDebugOption } from '@tanstack/ai/adapter-internals'
import { ChatRequest$outboundSchema } from '@openrouter/sdk/models'
import { createOpenRouterText } from '../src/adapters/text'
import type { OpenRouterTextModelOptions } from '../src/adapters/text'
import type { AdapterYieldChunk, Tool } from '@tanstack/ai'

// Test helper: a silent logger for test chatStream calls.
const testLogger = resolveDebugOption(false)
// Declare mockSend at module level
let mockSend: any
// Captures the most recent OpenRouter SDK constructor config so tests can
// assert that app-attribution headers (httpReferer, appTitle, etc.) actually
// reach the SDK rather than being silently dropped by the adapter.
let lastOpenRouterConfig: any

// Mock the fetch client. Keep the config so tests can check what reaches it.
vi.mock('../src/client', () => ({
  createOpenRouterChatClient: (config?: unknown) => {
    lastOpenRouterConfig = config
    return {
      chat: {
        send: (...args: Array<unknown>) => mockSend(...args),
      },
    }
  },
}))

const createAdapter = () =>
  createOpenRouterText('openai/gpt-4o-mini', 'test-key')

const toolArguments = JSON.stringify({ location: 'Berlin' })

const weatherTool: Tool = {
  name: 'lookup_weather',
  description: 'Return the forecast for a location',
}

// Helper to create async iterable from chunks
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

// Helper to setup the mock SDK client for streaming responses
function setupMockSdkClient(
  streamChunks: Array<Record<string, unknown>>,
  nonStreamResponse?: Record<string, unknown>,
) {
  mockSend = vi.fn().mockImplementation((params) => {
    if (params.chatRequest?.stream) {
      return Promise.resolve(createAsyncIterable(streamChunks))
    }
    return Promise.resolve(nonStreamResponse)
  })
}

describe('OpenRouter adapter option mapping', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('maps options into the Chat Completions API payload', async () => {
    const streamChunks = [
      {
        id: 'chatcmpl-123',
        model: 'openai/gpt-4o-mini',
        choices: [
          {
            delta: { content: 'It is sunny' },
            finishReason: null,
          },
        ],
      },
      {
        id: 'chatcmpl-123',
        model: 'openai/gpt-4o-mini',
        choices: [
          {
            delta: {},
            finishReason: 'stop',
          },
        ],
        usage: {
          promptTokens: 12,
          completionTokens: 4,
          totalTokens: 16,
        },
      },
    ]

    setupMockSdkClient(streamChunks)

    const adapter = createAdapter()

    // Sampling options now live exclusively in `modelOptions` (provider-native
    // camelCase wire names) rather than the root temperature/topP/maxTokens.
    const modelOptions: OpenRouterTextModelOptions = {
      toolChoice: 'auto',
      temperature: 0.25,
      topP: 0.6,
      maxCompletionTokens: 1024,
    }

    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of chat({
      threadId: 'thread-1',
      adapter,
      systemPrompts: ['Stay concise'],
      messages: [
        { role: 'user', content: 'How is the weather?' },
        {
          role: 'assistant',
          content: 'Let me check',
          toolCalls: [
            {
              id: 'call_weather',
              type: 'function',
              function: { name: 'lookup_weather', arguments: toolArguments },
            },
          ],
        },
        { role: 'tool', toolCallId: 'call_weather', content: '{"temp":72}' },
      ],
      tools: [weatherTool],
      modelOptions,
    })) {
      chunks.push(chunk)
    }

    expect(mockSend).toHaveBeenCalledTimes(1)

    const [rawParams] = mockSend.mock.calls[0]!
    const params = rawParams.chatRequest

    expect(params.model).toBe('openai/gpt-4o-mini')
    expect(params.temperature).toBe(0.25)
    expect(params.topP).toBe(0.6)
    expect(params.maxCompletionTokens).toBe(1024)
    expect(params.stream).toBe(true)
    expect(params.toolChoice).toBe('auto')

    expect(params.messages).toBeDefined()
    expect(Array.isArray(params.messages)).toBe(true)

    expect(params.tools).toBeDefined()
    expect(Array.isArray(params.tools)).toBe(true)
    expect(params.tools.length).toBeGreaterThan(0)

    // Check how the parameters are serialized through to the openrouter endpoint
    // Openrouter runs the params through an outbound Zod schema that expects camelCase
    const serialized = ChatRequest$outboundSchema.parse(params)

    // keys and remaps them to snake_case for the wire format.
    expect(serialized).toHaveProperty('model', 'openai/gpt-4o-mini')
    expect(serialized).toHaveProperty('temperature', 0.25)
    expect(serialized).toHaveProperty('top_p', 0.6)
    expect(serialized).toHaveProperty('max_completion_tokens', 1024)
    expect(serialized).toHaveProperty('stream', true)
    expect(serialized).toHaveProperty('tool_choice', 'auto')
  })

  it('sends function tools with strict: false and the schema as authored', async () => {
    setupMockSdkClient([
      {
        id: 'chatcmpl-strict',
        model: 'openai/gpt-4o-mini',
        choices: [{ delta: { content: 'ok' }, finishReason: 'stop' }],
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      },
    ])
    const inputSchema = {
      type: 'object',
      properties: {
        guitar: { type: 'string' },
        strings: { type: 'array', items: { type: 'string' }, minItems: 1 },
      },
      required: ['guitar'],
    }

    for await (const _ of chat({
      threadId: 'thread-1',
      adapter: createAdapter(),
      messages: [{ role: 'user', content: 'Hello' }],
      tools: [
        { name: 'recommend_guitar', description: 'Recommend', inputSchema },
      ],
    })) {
      // drain
    }

    const [rawParams] = mockSend.mock.calls[0]!
    const serialized = ChatRequest$outboundSchema.parse(rawParams.chatRequest)
    expect(serialized.tools?.[0]).toEqual({
      type: 'function',
      function: {
        name: 'recommend_guitar',
        description: 'Recommend',
        parameters: inputSchema,
        strict: false,
      },
    })
  })

  it('prepends mixed string + object-form systemPrompts as a role:system message and drops foreign metadata', async () => {
    const streamChunks = [
      {
        id: 'chatcmpl-sys',
        model: 'openai/gpt-4o-mini',
        choices: [{ delta: { content: 'ok' }, finishReason: 'stop' }],
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      },
    ]

    setupMockSdkClient(streamChunks)

    const adapter = createAdapter()

    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      systemPrompts: [
        'plain',
        { content: 'object-form' },
        // A foreign metadata field (anything other than `cache_control`) must
        // still be dropped and the system message kept as a plain joined
        // string. The cast simulates a stale JS / `as any` caller.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        { content: 'with-meta', metadata: { foreign: 'x' } } as any,
      ],
    })) {
      /* consume */
    }

    const [rawParams] = mockSend.mock.calls[0]!
    const params = rawParams.chatRequest
    const messages = params.messages as Array<{ role: string; content: string }>

    // OpenRouter injects systemPrompts as a positional role:system message
    // at the head of `messages` (not via a separate `system` field).
    expect(messages[0]).toEqual({
      role: 'system',
      content: 'plain\nobject-form\nwith-meta',
    })
    expect(messages[1]).toMatchObject({ role: 'user' })
    expect(JSON.stringify(params)).not.toContain('foreign')
  })

  it('forwards a system-prompt cache_control breakpoint as a content-array part', async () => {
    setupMockSdkClient([
      {
        id: 'chatcmpl-cache',
        model: 'anthropic/claude-sonnet-4.5',
        choices: [{ delta: { content: 'ok' }, finishReason: 'stop' }],
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      },
    ])

    const adapter = createOpenRouterText('anthropic/claude-sonnet-4.5', 'k')

    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      systemPrompts: [
        {
          content: 'Stable cached instructions.',
          metadata: { cache_control: { type: 'ephemeral' } },
        },
      ],
    })) {
      /* consume */
    }

    const [rawParams] = mockSend.mock.calls[0]!
    const params = rawParams.chatRequest

    // The system message becomes a content array carrying the directive
    // (camelCase pre-serialization).
    expect(params.messages[0]).toEqual({
      role: 'system',
      content: [
        {
          type: 'text',
          text: 'Stable cached instructions.',
          cacheControl: { type: 'ephemeral' },
        },
      ],
    })

    // And it survives the SDK's outbound (snake_case wire) serialization.
    const serialized = ChatRequest$outboundSchema.parse(params)
    const wireSystem = (
      serialized.messages as Array<Record<string, unknown>>
    )[0]
    expect(wireSystem).toEqual({
      role: 'system',
      content: [
        {
          type: 'text',
          text: 'Stable cached instructions.',
          cache_control: { type: 'ephemeral' },
        },
      ],
    })
  })

  it('puts the cache_control breakpoint only on the prompt that declared it; others are plain text parts in the same array', async () => {
    setupMockSdkClient([
      {
        id: 'chatcmpl-mixed',
        model: 'anthropic/claude-sonnet-4.5',
        choices: [{ delta: { content: 'ok' }, finishReason: 'stop' }],
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      },
    ])

    const adapter = createOpenRouterText('anthropic/claude-sonnet-4.5', 'k')

    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      systemPrompts: [
        {
          content: 'Cached prefix.',
          metadata: { cache_control: { type: 'ephemeral' } },
        },
        'Volatile suffix.',
      ],
    })) {
      /* consume */
    }

    const [rawParams] = mockSend.mock.calls[0]!
    const params = rawParams.chatRequest

    expect(params.messages[0]).toEqual({
      role: 'system',
      content: [
        {
          type: 'text',
          text: 'Cached prefix.',
          cacheControl: { type: 'ephemeral' },
        },
        { type: 'text', text: 'Volatile suffix.' },
      ],
    })
  })

  it('streams chat chunks with content and usage', async () => {
    const streamChunks = [
      {
        id: 'chatcmpl-stream',
        model: 'openai/gpt-4o-mini',
        choices: [
          {
            delta: { content: 'Hello ' },
            finishReason: null,
          },
        ],
      },
      {
        id: 'chatcmpl-stream',
        model: 'openai/gpt-4o-mini',
        choices: [
          {
            delta: { content: 'world' },
            finishReason: null,
          },
        ],
      },
      {
        id: 'chatcmpl-stream',
        model: 'openai/gpt-4o-mini',
        choices: [
          {
            delta: {},
            finishReason: 'stop',
          },
        ],
        usage: {
          promptTokens: 5,
          completionTokens: 2,
          totalTokens: 7,
        },
      },
    ]

    setupMockSdkClient(streamChunks)

    const adapter = createAdapter()
    const chunks: Array<AdapterYieldChunk> = []

    for await (const chunk of chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'Say hello' }],
    })) {
      chunks.push(chunk)
    }

    // AG-UI events: RUN_STARTED, TEXT_MESSAGE_START, TEXT_MESSAGE_CONTENT, ...
    const contentChunks = chunks.filter(
      (c) => c.type === 'TEXT_MESSAGE_CONTENT',
    )
    expect(contentChunks.length).toBe(2)

    expect(contentChunks[0]).toMatchObject({
      type: 'TEXT_MESSAGE_CONTENT',
      delta: 'Hello ',
    })

    expect(contentChunks[1]).toMatchObject({
      type: 'TEXT_MESSAGE_CONTENT',
      delta: 'world',
    })

    const runFinishedChunk = chunks.find((c) => c.type === 'RUN_FINISHED')
    expect(runFinishedChunk).toMatchObject({
      type: 'RUN_FINISHED',
    })
  })

  it('handles tool calls in streaming response', async () => {
    const streamChunks = [
      {
        id: 'chatcmpl-456',
        model: 'openai/gpt-4o-mini',
        choices: [
          {
            delta: {
              toolCalls: [
                {
                  index: 0,
                  id: 'call_abc123',
                  type: 'function',
                  function: {
                    name: 'lookup_weather',
                    arguments: '{"location":',
                  },
                },
              ],
            },
            finishReason: null,
          },
        ],
      },
      {
        id: 'chatcmpl-456',
        model: 'openai/gpt-4o-mini',
        choices: [
          {
            delta: {
              toolCalls: [
                {
                  index: 0,
                  function: {
                    arguments: '"Berlin"}',
                  },
                },
              ],
            },
            finishReason: null,
          },
        ],
      },
      {
        id: 'chatcmpl-456',
        model: 'openai/gpt-4o-mini',
        choices: [
          {
            delta: {},
            finishReason: 'tool_calls',
          },
        ],
        usage: {
          promptTokens: 10,
          completionTokens: 5,
          totalTokens: 15,
        },
      },
    ]

    setupMockSdkClient(streamChunks)

    const adapter = createAdapter()

    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini',
      messages: [{ role: 'user', content: 'What is the weather in Berlin?' }],
      tools: [weatherTool],
      logger: testLogger,
    })) {
      chunks.push(chunk)
    }

    // Check for AG-UI TOOL_CALL_END event
    const toolCallEndChunks = chunks.filter((c) => c.type === 'TOOL_CALL_END')
    expect(toolCallEndChunks.length).toBe(1)

    const toolCallEndChunk = toolCallEndChunks[0]
    if (toolCallEndChunk?.type === 'TOOL_CALL_END') {
      expect(toolCallEndChunk.toolCallName).toBe('lookup_weather')
      expect(toolCallEndChunk.input).toEqual({ location: 'Berlin' })
    }
  })

  it('reports length, not tool_calls, when the output limit cuts a tool call', async () => {
    setupMockSdkClient([
      {
        id: 'chatcmpl-cut',
        model: 'openai/gpt-4o-mini',
        choices: [
          {
            delta: {
              toolCalls: [
                {
                  index: 0,
                  id: 'call_cut',
                  type: 'function',
                  function: {
                    name: 'lookup_weather',
                    arguments: '{"location":"Ber',
                  },
                },
              ],
            },
            finishReason: null,
          },
        ],
      },
      {
        id: 'chatcmpl-cut',
        model: 'openai/gpt-4o-mini',
        choices: [{ delta: {}, finishReason: 'length' }],
        usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      },
    ])

    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of createAdapter().chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini',
      messages: [{ role: 'user', content: 'What is the weather in Berlin?' }],
      tools: [weatherTool],
      logger: testLogger,
    })) {
      chunks.push(chunk)
    }

    expect(chunks.filter((c) => c.type === 'TOOL_CALL_END')).toHaveLength(1)
    const runFinished = chunks.find((c) => c.type === 'RUN_FINISHED')
    expect(runFinished).toMatchObject({ finishReason: 'length' })
  })

  // finishReason=null closes the call in the post-stream drain.
  it.each([
    { raw: '{"n": 1.50}', finishReason: 'tool_calls' },
    { raw: '{"n": 1.50}', finishReason: null },
    { raw: '{"a":', finishReason: 'tool_calls' },
    { raw: '{"a":', finishReason: null },
  ])(
    'sends the raw argument string $raw as args on TOOL_CALL_END (finishReason=$finishReason)',
    async ({ raw, finishReason }) => {
      setupMockSdkClient([
        {
          id: 'chatcmpl-raw',
          model: 'openai/gpt-4o-mini',
          choices: [
            {
              delta: {
                toolCalls: [
                  {
                    index: 0,
                    id: 'call_raw',
                    type: 'function',
                    function: { name: 'lookup_weather', arguments: raw },
                  },
                ],
              },
              finishReason,
            },
          ],
        },
      ])

      const chunks: Array<AdapterYieldChunk> = []
      for await (const chunk of createAdapter().chatStream({
        threadId: 'thread-1',
        model: 'openai/gpt-4o-mini',
        messages: [{ role: 'user', content: 'Weather?' }],
        tools: [weatherTool],
        logger: testLogger,
      })) {
        chunks.push(chunk)
      }

      const toolEnd = chunks.find((c) => c.type === 'TOOL_CALL_END')
      expect(toolEnd).toMatchObject({ toolCallId: 'call_raw', args: raw })
      if (raw === '{"a":') expect(toolEnd).not.toHaveProperty('input')
      else expect(toolEnd).toMatchObject({ input: { n: 1.5 } })
    },
  )

  it('emits parentMessageId on tool-first tool calls matching the assistant message id', async () => {
    // Tool call streams before any text content. parentMessageId must bind the
    // tool call to the same assistant message id the eventual TEXT_MESSAGE_START
    // uses so the message id stays stable mid-stream (#477).
    const streamChunks = [
      {
        id: 'chatcmpl-tf',
        model: 'openai/gpt-4o-mini',
        choices: [
          {
            delta: {
              toolCalls: [
                {
                  index: 0,
                  id: 'call_tf',
                  type: 'function',
                  function: {
                    name: 'lookup_weather',
                    arguments: '{"location":"Berlin"}',
                  },
                },
              ],
            },
            finishReason: null,
          },
        ],
      },
      {
        id: 'chatcmpl-tf',
        model: 'openai/gpt-4o-mini',
        choices: [{ delta: { content: 'It is sunny.' }, finishReason: null }],
      },
      {
        id: 'chatcmpl-tf',
        model: 'openai/gpt-4o-mini',
        choices: [{ delta: {}, finishReason: 'stop' }],
        usage: { promptTokens: 10, completionTokens: 7, totalTokens: 17 },
      },
    ]

    setupMockSdkClient(streamChunks)

    const adapter = createAdapter()

    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini',
      messages: [{ role: 'user', content: 'What is the weather in Berlin?' }],
      tools: [weatherTool],
      logger: testLogger,
    })) {
      chunks.push(chunk)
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

  it('handles multimodal input with text and image', async () => {
    const streamChunks = [
      {
        id: 'chatcmpl-multimodal',
        model: 'openai/gpt-4o-mini',
        choices: [
          {
            delta: { content: 'I can see the image' },
            finishReason: 'stop',
          },
        ],
        usage: { promptTokens: 50, completionTokens: 5, totalTokens: 55 },
      },
    ]

    setupMockSdkClient(streamChunks)

    const adapter = createAdapter()

    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', content: 'What do you see?' },
            {
              type: 'image',
              source: { type: 'url', value: 'https://example.com/image.jpg' },
            },
          ],
        },
      ],
    })) {
    }

    const [rawParams] = mockSend.mock.calls[0]!
    const params = rawParams.chatRequest

    const contentParts = params.messages[0].content
    expect(contentParts[0]).toMatchObject({
      type: 'text',
      text: 'What do you see?',
    })
    expect(contentParts[1]).toMatchObject({
      type: 'image_url',
      imageUrl: { url: 'https://example.com/image.jpg' },
    })
  })

  it('defaults base64 image data URIs to application/octet-stream when mimeType is missing', async () => {
    setupMockSdkClient([
      {
        id: 'x',
        model: 'openai/gpt-4o-mini',
        choices: [{ delta: { content: 'ok' }, finishReason: 'stop' }],
      },
    ])
    const adapter = createAdapter()
    for await (const _ of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', content: 'see image' },
            {
              type: 'image',
              // The TS type requires `mimeType` on data sources, but at
              // runtime a JS caller (or a cast) can still elide it. Cast
              // to bypass the type check so the adapter's defensive
              // default — `application/octet-stream` — is exercised; the
              // alternative is a literal `data:undefined;base64,...` URI
              // that the upstream rejects.
              source: { type: 'data', value: 'aGVsbG8=' } as any,
            },
          ],
        },
      ],
      logger: testLogger,
    })) {
      // consume
    }

    const [rawParams] = mockSend.mock.calls[0]!
    const params = rawParams.chatRequest
    const imagePart = params.messages[0].content.find(
      (p: any) => p.type === 'image_url',
    )
    expect(imagePart).toBeDefined()
    expect(imagePart.imageUrl.url).toBe(
      'data:application/octet-stream;base64,aGVsbG8=',
    )
    expect(imagePart.imageUrl.url).not.toContain('undefined')
  })

  it('yields error chunk on SDK error', async () => {
    mockSend = vi.fn().mockRejectedValueOnce(new Error('Invalid API key'))

    const adapter = createAdapter()

    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini',
      messages: [{ role: 'user', content: 'Hello' }],
      logger: testLogger,
    })) {
      chunks.push(chunk)
    }

    expect(chunks.length).toBeGreaterThanOrEqual(1)
    // Should emit AG-UI RUN_ERROR
    const errorChunk = chunks.find((c) => c.type === 'RUN_ERROR')
    expect(errorChunk).toBeDefined()

    if (errorChunk && errorChunk.type === 'RUN_ERROR') {
      expect(errorChunk.error?.message).toBe('Invalid API key')
    }
  })
})

describe('OpenRouter AG-UI event emission', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('emits RUN_STARTED as the first event', async () => {
    const streamChunks = [
      {
        id: 'chatcmpl-123',
        model: 'openai/gpt-4o-mini',
        choices: [
          {
            delta: { content: 'Hello' },
            finishReason: null,
          },
        ],
      },
      {
        id: 'chatcmpl-123',
        model: 'openai/gpt-4o-mini',
        choices: [
          {
            delta: {},
            finishReason: 'stop',
          },
        ],
        usage: {
          promptTokens: 5,
          completionTokens: 1,
          totalTokens: 6,
        },
      },
    ]

    setupMockSdkClient(streamChunks)
    const adapter = createAdapter()
    const chunks: Array<AdapterYieldChunk> = []

    for await (const chunk of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini',
      messages: [{ role: 'user', content: 'Hello' }],
      logger: testLogger,
    })) {
      chunks.push(chunk)
    }

    expect(chunks[0]?.type).toBe('RUN_STARTED')
    if (chunks[0]?.type === 'RUN_STARTED') {
      expect(chunks[0].runId).toBeDefined()
      expect(chunks[0].model).toBe('openai/gpt-4o-mini')
    }
  })

  it('emits TEXT_MESSAGE_START before TEXT_MESSAGE_CONTENT', async () => {
    const streamChunks = [
      {
        id: 'chatcmpl-123',
        model: 'openai/gpt-4o-mini',
        choices: [
          {
            delta: { content: 'Hello' },
            finishReason: null,
          },
        ],
      },
      {
        id: 'chatcmpl-123',
        model: 'openai/gpt-4o-mini',
        choices: [
          {
            delta: {},
            finishReason: 'stop',
          },
        ],
        usage: {
          promptTokens: 5,
          completionTokens: 1,
          totalTokens: 6,
        },
      },
    ]

    setupMockSdkClient(streamChunks)
    const adapter = createAdapter()
    const chunks: Array<AdapterYieldChunk> = []

    for await (const chunk of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini',
      messages: [{ role: 'user', content: 'Hello' }],
      logger: testLogger,
    })) {
      chunks.push(chunk)
    }

    const textStartIndex = chunks.findIndex(
      (c) => c.type === 'TEXT_MESSAGE_START',
    )
    const textContentIndex = chunks.findIndex(
      (c) => c.type === 'TEXT_MESSAGE_CONTENT',
    )

    expect(textStartIndex).toBeGreaterThan(-1)
    expect(textContentIndex).toBeGreaterThan(-1)
    expect(textStartIndex).toBeLessThan(textContentIndex)

    const textStart = chunks[textStartIndex]
    if (textStart?.type === 'TEXT_MESSAGE_START') {
      expect(textStart.messageId).toBeDefined()
      expect(textStart.role).toBe('assistant')
    }
  })

  it('emits TEXT_MESSAGE_END and RUN_FINISHED at the end', async () => {
    const streamChunks = [
      {
        id: 'chatcmpl-123',
        model: 'openai/gpt-4o-mini',
        choices: [
          {
            delta: { content: 'Hello' },
            finishReason: null,
          },
        ],
      },
      {
        id: 'chatcmpl-123',
        model: 'openai/gpt-4o-mini',
        choices: [
          {
            delta: {},
            finishReason: 'stop',
          },
        ],
        usage: {
          promptTokens: 5,
          completionTokens: 1,
          totalTokens: 6,
        },
      },
    ]

    setupMockSdkClient(streamChunks)
    const adapter = createAdapter()
    const chunks: Array<AdapterYieldChunk> = []

    for await (const chunk of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini',
      messages: [{ role: 'user', content: 'Hello' }],
      logger: testLogger,
    })) {
      chunks.push(chunk)
    }

    const textEndChunk = chunks.find((c) => c.type === 'TEXT_MESSAGE_END')
    expect(textEndChunk).toBeDefined()
    if (textEndChunk?.type === 'TEXT_MESSAGE_END') {
      expect(textEndChunk.messageId).toBeDefined()
    }

    const runFinishedChunk = chunks.find((c) => c.type === 'RUN_FINISHED')
    expect(runFinishedChunk).toBeDefined()
    if (runFinishedChunk?.type === 'RUN_FINISHED') {
      expect(runFinishedChunk.runId).toBeDefined()
      expect(runFinishedChunk.finishReason).toBe('stop')
      expect(runFinishedChunk.usage).toMatchObject({
        promptTokens: 5,
        completionTokens: 1,
        totalTokens: 6,
      })
    }
  })

  it('emits AG-UI tool call events', async () => {
    const streamChunks = [
      {
        id: 'chatcmpl-456',
        model: 'openai/gpt-4o-mini',
        choices: [
          {
            delta: {
              toolCalls: [
                {
                  index: 0,
                  id: 'call_abc123',
                  type: 'function',
                  function: {
                    name: 'lookup_weather',
                    arguments: '{"location":',
                  },
                },
              ],
            },
            finishReason: null,
          },
        ],
      },
      {
        id: 'chatcmpl-456',
        model: 'openai/gpt-4o-mini',
        choices: [
          {
            delta: {
              toolCalls: [
                {
                  index: 0,
                  function: {
                    arguments: '"Berlin"}',
                  },
                },
              ],
            },
            finishReason: null,
          },
        ],
      },
      {
        id: 'chatcmpl-456',
        model: 'openai/gpt-4o-mini',
        choices: [
          {
            delta: {},
            finishReason: 'tool_calls',
          },
        ],
        usage: {
          promptTokens: 10,
          completionTokens: 5,
          totalTokens: 15,
        },
      },
    ]

    setupMockSdkClient(streamChunks)
    const adapter = createAdapter()
    const chunks: Array<AdapterYieldChunk> = []

    for await (const chunk of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini',
      messages: [{ role: 'user', content: 'Weather in Berlin?' }],
      tools: [weatherTool],
      logger: testLogger,
    })) {
      chunks.push(chunk)
    }

    // Check AG-UI tool events
    const toolStartChunk = chunks.find((c) => c.type === 'TOOL_CALL_START')
    expect(toolStartChunk).toBeDefined()
    if (toolStartChunk?.type === 'TOOL_CALL_START') {
      expect(toolStartChunk.toolCallId).toBe('call_abc123')
      expect(toolStartChunk.toolCallName).toBe('lookup_weather')
    }

    const toolArgsChunks = chunks.filter((c) => c.type === 'TOOL_CALL_ARGS')
    expect(toolArgsChunks.length).toBeGreaterThan(0)

    const toolEndChunk = chunks.find((c) => c.type === 'TOOL_CALL_END')
    expect(toolEndChunk).toBeDefined()
    if (toolEndChunk?.type === 'TOOL_CALL_END') {
      expect(toolEndChunk.toolCallId).toBe('call_abc123')
      expect(toolEndChunk.toolCallName).toBe('lookup_weather')
      expect(toolEndChunk.input).toEqual({ location: 'Berlin' })
    }

    // Check finish reason
    const runFinishedChunk = chunks.find((c) => c.type === 'RUN_FINISHED')
    if (runFinishedChunk?.type === 'RUN_FINISHED') {
      expect(runFinishedChunk.finishReason).toBe('tool_calls')
    }
  })

  it('emits RUN_ERROR on SDK error', async () => {
    mockSend = vi.fn().mockRejectedValueOnce(new Error('API key invalid'))

    const adapter = createAdapter()
    const chunks: Array<AdapterYieldChunk> = []

    for await (const chunk of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini',
      messages: [{ role: 'user', content: 'Hello' }],
      logger: testLogger,
    })) {
      chunks.push(chunk)
    }

    // Should emit RUN_STARTED even on error
    const runStartedChunk = chunks.find((c) => c.type === 'RUN_STARTED')
    expect(runStartedChunk).toBeDefined()

    // Should emit RUN_ERROR
    const runErrorChunk = chunks.find((c) => c.type === 'RUN_ERROR')
    expect(runErrorChunk).toBeDefined()
    if (runErrorChunk?.type === 'RUN_ERROR') {
      expect(runErrorChunk.error?.message).toBe('API key invalid')
    }
  })

  it('emits proper AG-UI event sequence', async () => {
    const streamChunks = [
      {
        id: 'chatcmpl-123',
        model: 'openai/gpt-4o-mini',
        choices: [
          {
            delta: { content: 'Hello world' },
            finishReason: null,
          },
        ],
      },
      {
        id: 'chatcmpl-123',
        model: 'openai/gpt-4o-mini',
        choices: [
          {
            delta: {},
            finishReason: 'stop',
          },
        ],
        usage: {
          promptTokens: 5,
          completionTokens: 2,
          totalTokens: 7,
        },
      },
    ]

    setupMockSdkClient(streamChunks)
    const adapter = createAdapter()
    const chunks: Array<AdapterYieldChunk> = []

    for await (const chunk of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini',
      messages: [{ role: 'user', content: 'Hello' }],
      logger: testLogger,
    })) {
      chunks.push(chunk)
    }

    // Verify proper AG-UI event sequence
    const eventTypes = chunks.map((c) => c.type)

    // Should start with RUN_STARTED
    expect(eventTypes[0]).toBe('RUN_STARTED')

    // Should have TEXT_MESSAGE_START before TEXT_MESSAGE_CONTENT
    const textStartIndex = eventTypes.indexOf('TEXT_MESSAGE_START' as any)
    const textContentIndex = eventTypes.indexOf('TEXT_MESSAGE_CONTENT' as any)
    expect(textStartIndex).toBeGreaterThan(-1)
    expect(textContentIndex).toBeGreaterThan(textStartIndex)

    // Should have TEXT_MESSAGE_END before RUN_FINISHED
    const textEndIndex = eventTypes.indexOf('TEXT_MESSAGE_END' as any)
    const runFinishedIndex = eventTypes.indexOf('RUN_FINISHED' as any)
    expect(textEndIndex).toBeGreaterThan(-1)
    expect(runFinishedIndex).toBeGreaterThan(textEndIndex)

    // Verify RUN_FINISHED has proper data
    const runFinishedChunk = chunks.find((c) => c.type === 'RUN_FINISHED')
    if (runFinishedChunk?.type === 'RUN_FINISHED') {
      expect(runFinishedChunk.finishReason).toBe('stop')
      expect(runFinishedChunk.usage).toBeDefined()
    }
  })

  it('emits RUN_ERROR on inline error chunk', async () => {
    const streamChunks = [
      {
        id: 'chatcmpl-err',
        model: 'openai/gpt-4o-mini',
        choices: [] as Array<unknown>,
        error: { message: 'Rate limit exceeded', code: 429 },
      },
    ]

    setupMockSdkClient(streamChunks)
    const adapter = createAdapter()
    const chunks: Array<AdapterYieldChunk> = []

    for await (const chunk of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini',
      messages: [{ role: 'user', content: 'Hello' }],
      logger: testLogger,
    })) {
      chunks.push(chunk)
    }

    const runErrorChunk = chunks.find((c) => c.type === 'RUN_ERROR')
    expect(runErrorChunk).toBeDefined()
    if (runErrorChunk?.type === 'RUN_ERROR') {
      expect(runErrorChunk.error?.message).toBe('Rate limit exceeded')
      // Provider error codes arrive as numbers (429, 500, etc.). The chunk
      // adapter passes the raw value through and `toRunErrorPayload` coerces
      // finite numbers via `String(...)`.
      expect(runErrorChunk.error?.code).toBe('429')
    }
  })

  it('forwards the inline error body as RUN_ERROR.rawEvent', async () => {
    // The mid-stream rethrow attaches the parsed `chunk.error` to the thrown
    // error so the catch can surface it as `rawEvent`. Note: the real SDK
    // strips unknown keys from in-band stream errors to `{ code, message }`;
    // richer provider `metadata` survives only on pre-stream HTTP errors.
    const errorBody = {
      message: 'Provider returned error',
      code: 502,
      metadata: { provider_name: 'anthropic', raw: 'upstream overloaded' },
    }
    const streamChunks = [
      {
        id: 'chatcmpl-err',
        model: 'anthropic/claude-sonnet-4.6',
        choices: [] as Array<unknown>,
        error: errorBody,
      },
    ]

    setupMockSdkClient(streamChunks)
    const adapter = createAdapter()
    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of adapter.chatStream({
      threadId: 'thread-1',
      model: 'anthropic/claude-sonnet-4.6',
      messages: [{ role: 'user', content: 'Hello' }],
      logger: testLogger,
    })) {
      chunks.push(chunk)
    }

    const runErrorChunk = chunks.find((c) => c.type === 'RUN_ERROR')
    expect(runErrorChunk).toBeDefined()
    if (runErrorChunk?.type === 'RUN_ERROR') {
      expect(runErrorChunk.rawEvent).toEqual(errorBody)
    }
  })

  it('drops object-shaped error.code rather than shipping "[object Object]"', async () => {
    // A misbehaving upstream sending an object as `error.code` previously
    // surfaced as `code: "[object Object]"` in RUN_ERROR because the chunk
    // adapter pre-stringified anything non-null. The current code path passes
    // the raw value through; `toRunErrorPayload`'s typeof gate drops it.
    const streamChunks = [
      {
        id: 'chatcmpl-bad',
        model: 'openai/gpt-4o-mini',
        choices: [] as Array<unknown>,
        error: { message: 'weird', code: { nested: 'oops' } },
      },
    ]
    setupMockSdkClient(streamChunks)
    const adapter = createAdapter()
    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini',
      messages: [{ role: 'user', content: 'hi' }],
      logger: testLogger,
    })) {
      chunks.push(chunk)
    }
    const runErr = chunks.find((c) => c.type === 'RUN_ERROR')
    expect(runErr).toBeDefined()
    if (runErr?.type === 'RUN_ERROR') {
      expect(runErr.error?.message).toBe('weird')
      expect(runErr.error?.code).toBeUndefined()
    }
  })
})

describe('OpenRouter structured output', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('sends responseFormat with json_schema instead of tools', async () => {
    const nonStreamResponse = {
      choices: [
        {
          message: {
            content: '{"name":"Alice","age":30}',
          },
        },
      ],
    }

    setupMockSdkClient([], nonStreamResponse)
    const adapter = createAdapter()

    const outputSchema = {
      type: 'object',
      properties: {
        name: { type: 'string' },
        age: { type: 'number' },
      },
      required: ['name', 'age'],
    }

    const result = await adapter.structuredOutput({
      chatOptions: {
        threadId: 'thread-1',
        model: 'openai/gpt-4o-mini',
        messages: [{ role: 'user', content: 'Give me a person' }],
        logger: testLogger,
      },
      outputSchema,
    })

    expect(result.data).toEqual({ name: 'Alice', age: 30 })
    expect(result.rawText).toBe('{"name":"Alice","age":30}')

    // Verify SDK was called with responseFormat, not tools. The schema is
    // transformed to be OpenAI-strict compatible before being sent:
    // additionalProperties defaults to false even if the caller didn't set it.
    const [rawParams] = mockSend.mock.calls[0]!
    const params = rawParams.chatRequest
    expect(params.responseFormat).toEqual({
      type: 'json_schema',
      jsonSchema: {
        name: 'structured_output',
        schema: {
          ...outputSchema,
          additionalProperties: false,
        },
        strict: true,
      },
    })
    expect(params.tools).toBeUndefined()
    expect(params.toolChoice).toBeUndefined()
    expect(params.stream).toBe(false)
  })

  it('reports a finishReason=length response as truncation, not a parse error (#1426)', async () => {
    const nonStreamResponse = {
      choices: [
        {
          message: { content: '{"title":"Hel' },
          finishReason: 'length',
        },
      ],
    }

    setupMockSdkClient([], nonStreamResponse)
    const adapter = createAdapter()

    await expect(
      adapter.structuredOutput({
        chatOptions: {
          threadId: 'thread-1',
          model: 'openai/gpt-4o-mini',
          messages: [
            { role: 'user', content: 'Return a short title as JSON.' },
          ],
          logger: testLogger,
        },
        outputSchema: {
          type: 'object',
          properties: { title: { type: 'string' } },
          required: ['title'],
        },
      }),
    ).rejects.toThrow(/cut off because the maximum token limit was reached/)
  })

  // `chat({ outputSchema })` uses structuredOutputStream, so the stream path
  // needs the same truncation report (#1426).
  it.each([
    ['truncated JSON', '{"title":"Hel'],
    ['no content', ''],
  ])(
    'structuredOutputStream emits RUN_ERROR { code: "max_tokens" } on finishReason=length (%s)',
    async (_label, content) => {
      setupMockSdkClient([
        {
          id: 'gen-1',
          model: 'openai/gpt-4o-mini',
          choices: [{ delta: { content }, finishReason: 'length' }],
        },
      ])
      const adapter = createAdapter()

      const chunks: Array<AdapterYieldChunk> = []
      for await (const chunk of adapter.structuredOutputStream({
        chatOptions: {
          threadId: 'thread-1',
          model: 'openai/gpt-4o-mini',
          messages: [{ role: 'user', content: 'Return a title as JSON.' }],
          logger: testLogger,
        },
        outputSchema: {
          type: 'object',
          properties: { title: { type: 'string' } },
          required: ['title'],
        },
      })) {
        chunks.push(chunk)
      }

      const runError = chunks.find((c) => c.type === 'RUN_ERROR') as
        | { code?: string; message?: string }
        | undefined
      expect(runError?.code).toBe('max_tokens')
      expect(runError?.message).toMatch(
        /cut off because the maximum token limit was reached/,
      )
    },
  )

  it('reports finishReason=length as truncation even when content is empty (reasoning budget exhausted)', async () => {
    const nonStreamResponse = {
      choices: [{ message: { content: null }, finishReason: 'length' }],
    }

    setupMockSdkClient([], nonStreamResponse)
    const adapter = createAdapter()

    await expect(
      adapter.structuredOutput({
        chatOptions: {
          threadId: 'thread-1',
          model: 'openai/gpt-4o-mini',
          messages: [
            { role: 'user', content: 'Return a short title as JSON.' },
          ],
          logger: testLogger,
        },
        outputSchema: {
          type: 'object',
          properties: { title: { type: 'string' } },
          required: ['title'],
        },
      }),
    ).rejects.toThrow(/cut off because the maximum token limit was reached/)
  })

  it('forwards response.usage tokens and cost on structuredOutput (#1076)', async () => {
    // Regression: structuredOutput used to return only { data, rawText },
    // dropping OpenRouter usage/cost so middleware onFinish/onUsage saw
    // nothing after non-stream structured calls.
    const nonStreamResponse = {
      choices: [
        {
          message: {
            content: '{"title":"Hello"}',
          },
        },
      ],
      usage: {
        promptTokens: 12,
        completionTokens: 4,
        totalTokens: 16,
        cost: 0.00042,
        costDetails: { upstreamInferenceCost: 0.0003 },
      },
    }

    setupMockSdkClient([], nonStreamResponse)
    const adapter = createAdapter()

    const result = await adapter.structuredOutput({
      chatOptions: {
        threadId: 'thread-1',
        model: 'openai/gpt-4o-mini',
        messages: [{ role: 'user', content: 'Return a short title as JSON.' }],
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
      promptTokens: 12,
      completionTokens: 4,
      totalTokens: 16,
      cost: 0.00042,
      costDetails: { upstreamCost: 0.0003 },
    })
  })

  it('omits usage when the provider reports none on structuredOutput', async () => {
    setupMockSdkClient([], {
      choices: [{ message: { content: '{"title":"x"}' } }],
    })
    const adapter = createAdapter()

    const result = await adapter.structuredOutput({
      chatOptions: {
        threadId: 'thread-1',
        model: 'openai/gpt-4o-mini',
        messages: [{ role: 'user', content: 'title' }],
        logger: testLogger,
      },
      outputSchema: {
        type: 'object',
        properties: { title: { type: 'string' } },
        required: ['title'],
      },
    })

    expect(result.usage).toBeUndefined()
  })

  it('honors json_object for non-streaming structured output', async () => {
    setupMockSdkClient([], {
      choices: [
        {
          message: {
            content: '{"name":"Alice","age":30}',
          },
        },
      ],
    })
    const adapter = createAdapter()

    const result = await adapter.structuredOutput({
      chatOptions: {
        threadId: 'thread-1',
        model: 'openai/gpt-4o-mini',
        messages: [{ role: 'user', content: 'Give me a person as json' }],
        logger: testLogger,
        modelOptions: {
          responseFormat: { type: 'json_object' },
        },
      },
      outputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          age: { type: 'number' },
        },
        required: ['name', 'age'],
      },
    })

    expect(result.data).toEqual({ name: 'Alice', age: 30 })
    const [rawParams] = mockSend.mock.calls[0]!
    expect(rawParams.chatRequest.responseFormat).toEqual({
      type: 'json_object',
    })
    expect(rawParams.chatRequest.stream).toBe(false)
  })

  it('makes schema OpenAI-strict compatible before sending', async () => {
    // Regression: upstream providers (OpenAI) reject json_schema requests with
    // strict: true unless every object sets additionalProperties: false and
    // lists every property in required. Prior to the fix, the adapter forwarded
    // the schema unchanged and OpenRouter returned "Provider returned error".
    const nonStreamResponse = {
      choices: [
        {
          message: { content: '{"title":"x","tags":["a"]}' },
        },
      ],
    }
    setupMockSdkClient([], nonStreamResponse)
    const adapter = createAdapter()

    const outputSchema = {
      type: 'object',
      properties: {
        title: { type: 'string' },
        description: { type: 'string' },
        tags: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              weight: { type: 'number' },
            },
            required: ['name'],
          },
        },
      },
      required: ['title'],
    }

    await adapter.structuredOutput({
      chatOptions: {
        threadId: 'thread-1',
        model: 'openai/gpt-4o-mini',
        messages: [{ role: 'user', content: 'Generate' }],
        logger: testLogger,
      },
      outputSchema,
    })

    const [rawParams] = mockSend.mock.calls[0]!
    const sentSchema = rawParams.chatRequest.responseFormat.jsonSchema.schema

    // Root object: all props required, additionalProperties: false
    expect(sentSchema.additionalProperties).toBe(false)
    expect(sentSchema.required).toEqual(['title', 'description', 'tags'])
    // Optional primitive is made nullable
    expect(sentSchema.properties.description.type).toEqual(['string', 'null'])
    // Optional array must also be made nullable (strict mode requires every
    // required property to be nullable if it was originally optional)
    expect(sentSchema.properties.tags.type).toEqual(['array', 'null'])
    // Nested array items: same transformation applied recursively
    expect(sentSchema.properties.tags.items.additionalProperties).toBe(false)
    expect(sentSchema.properties.tags.items.required).toEqual([
      'name',
      'weight',
    ])
    expect(sentSchema.properties.tags.items.properties.weight.type).toEqual([
      'number',
      'null',
    ])
  })

  it('makes optional nested objects nullable under strict mode', async () => {
    const nonStreamResponse = {
      choices: [{ message: { content: '{"id":"x","meta":null}' } }],
    }
    setupMockSdkClient([], nonStreamResponse)
    const adapter = createAdapter()

    const outputSchema = {
      type: 'object',
      properties: {
        id: { type: 'string' },
        meta: {
          type: 'object',
          properties: {
            createdAt: { type: 'string' },
          },
          required: ['createdAt'],
        },
      },
      required: ['id'],
    }

    await adapter.structuredOutput({
      chatOptions: {
        threadId: 'thread-1',
        model: 'openai/gpt-4o-mini',
        messages: [{ role: 'user', content: 'Generate' }],
        logger: testLogger,
      },
      outputSchema,
    })

    const [rawParams] = mockSend.mock.calls[0]!
    const sentSchema = rawParams.chatRequest.responseFormat.jsonSchema.schema

    expect(sentSchema.required).toEqual(['id', 'meta'])
    expect(sentSchema.properties.meta.type).toEqual(['object', 'null'])
    // Inner object still strict-compatible
    expect(sentSchema.properties.meta.additionalProperties).toBe(false)
    expect(sentSchema.properties.meta.required).toEqual(['createdAt'])
  })

  it('flows through core chat() entrypoint with strict transformation', async () => {
    // End-to-end via chat(): schema converted by the core, then made
    // strict-compatible by the adapter before the SDK call.
    const outputSchema = {
      type: 'object',
      properties: {
        name: { type: 'string' },
        age: { type: 'number' },
        nickname: { type: 'string' },
      },
      // nickname is intentionally optional — it should be made nullable and
      // added to required[] by the adapter's strict transformation.
      required: ['name', 'age'],
    }

    const personJson = '{"name":"Alice","age":30,"nickname":null}'

    // With no tools, the engine skips the agent loop and goes straight to
    // structuredOutputStream — which sends `stream: true` to the SDK. So the
    // structured payload arrives via the streaming mock.
    setupMockSdkClient([
      {
        id: 'c1',
        model: 'openai/gpt-4o-mini',
        choices: [{ delta: { content: personJson }, finishReason: 'stop' }],
      },
    ])
    const adapter = createAdapter()

    const result = await chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'Give me a person' }],
      outputSchema,
    })

    // `nickname` was optional, so strict-mode widening made it `required` +
    // nullable and the provider returned `null` for the absent value. The
    // engine un-widens that synthesized null before returning, so the optional
    // field reads back as absent — matching `.optional()` semantics — rather
    // than leaking the synthetic `null` through.
    expect(result).toEqual({ name: 'Alice', age: 30 })
    expect('nickname' in (result as object)).toBe(false)

    // The structured-output streaming call carries the strict-transformed schema.
    const structuredCall = mockSend.mock.calls.find(
      ([args]: Array<any>) => args.chatRequest.responseFormat,
    )
    expect(structuredCall).toBeDefined()
    const sentSchema =
      structuredCall[0].chatRequest.responseFormat.jsonSchema.schema

    expect(sentSchema.additionalProperties).toBe(false)
    expect(sentSchema.required).toEqual(['name', 'age', 'nickname'])
    expect(sentSchema.properties.nickname.type).toEqual(['string', 'null'])
  })

  it('honors json_object through core chat() structured streaming', async () => {
    setupMockSdkClient([
      {
        id: 'c-json-object',
        model: 'openai/gpt-4o-mini',
        choices: [
          {
            delta: { content: '{"name":"Alice","age":30}' },
            finishReason: 'stop',
          },
        ],
      },
    ])
    const adapter = createAdapter()

    const result = await chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'Give me a person as json' }],
      modelOptions: {
        responseFormat: { type: 'json_object' },
      },
      outputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          age: { type: 'number' },
        },
        required: ['name', 'age'],
      },
    })

    expect(result).toEqual({ name: 'Alice', age: 30 })
    const [rawParams] = mockSend.mock.calls[0]!
    expect(rawParams.chatRequest.responseFormat).toEqual({
      type: 'json_object',
    })
    expect(rawParams.chatRequest.stream).toBe(true)
  })

  it('sends json_object and the schema prompt for a response-format-only model', async () => {
    setupMockSdkClient([
      {
        id: 'c-auto',
        model: 'qwen/qwen3.7-flash',
        choices: [
          {
            delta: { content: '{"name":"Alice","age":30}' },
            finishReason: 'stop',
          },
        ],
      },
    ])
    const adapter = createOpenRouterText('qwen/qwen3.7-flash', 'test-key')

    const result = await chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'Give me a person as json' }],
      outputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          age: { type: 'number' },
        },
        required: ['name', 'age'],
      },
    })

    expect(result).toEqual({ name: 'Alice', age: 30 })
    const structuredCall = mockSend.mock.calls.find(
      ([args]: Array<any>) => args.chatRequest.responseFormat,
    )
    expect(structuredCall?.[0].chatRequest.responseFormat).toEqual({
      type: 'json_object',
    })
    expect(structuredCall?.[0].chatRequest.messages[0]).toEqual({
      role: 'system',
      content: expect.stringContaining('"required":["name","age"]'),
    })
  })

  it('keeps json_schema on a strict structured-output model', async () => {
    setupMockSdkClient([
      {
        id: 'c-strict',
        model: 'openai/gpt-4o-mini',
        choices: [
          {
            delta: { content: '{"name":"Alice","age":30}' },
            finishReason: 'stop',
          },
        ],
      },
    ])
    const adapter = createAdapter()

    await chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'Give me a person as json' }],
      outputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          age: { type: 'number' },
        },
        required: ['name', 'age'],
      },
    })

    const [rawParams] = mockSend.mock.calls[0]!
    expect(rawParams.chatRequest.responseFormat.type).toBe('json_schema')
  })

  it('respects includeUsage false for structured output streams', async () => {
    setupMockSdkClient([
      {
        id: 'c1',
        model: 'anthropic/claude-sonnet-4.5',
        choices: [{ delta: { content: '{"ok":true}' }, finishReason: 'stop' }],
      },
    ])
    const adapter = createAdapter()

    await chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'Respond with ok' }],
      modelOptions: { streamOptions: { includeUsage: false } },
      outputSchema: {
        type: 'object',
        properties: { ok: { type: 'boolean' } },
        required: ['ok'],
      },
    })

    const structuredCall = mockSend.mock.calls.find(
      ([args]: Array<any>) => args.chatRequest.responseFormat,
    )
    expect(structuredCall).toBeDefined()
    // The SDK sends JSON.stringify of the outbound schema result.
    const body = JSON.parse(
      JSON.stringify(
        ChatRequest$outboundSchema.parse(structuredCall[0].chatRequest),
      ),
    )
    expect(body).not.toHaveProperty('stream_options')
  })

  it('parses JSON response content correctly', async () => {
    const nonStreamResponse = {
      choices: [
        {
          message: {
            content: '{"items":[1,2,3],"total":3}',
          },
        },
      ],
    }

    setupMockSdkClient([], nonStreamResponse)
    const adapter = createAdapter()

    const result = await adapter.structuredOutput({
      chatOptions: {
        threadId: 'thread-1',
        model: 'openai/gpt-4o-mini',
        messages: [{ role: 'user', content: 'List items' }],
        logger: testLogger,
      },
      outputSchema: { type: 'object' },
    })

    expect(result.data).toEqual({ items: [1, 2, 3], total: 3 })
  })

  it('throws on malformed JSON response', async () => {
    const nonStreamResponse = {
      choices: [
        {
          message: {
            content: 'not valid json{',
          },
        },
      ],
    }

    setupMockSdkClient([], nonStreamResponse)
    const adapter = createAdapter()

    await expect(
      adapter.structuredOutput({
        chatOptions: {
          threadId: 'thread-1',
          model: 'openai/gpt-4o-mini',
          messages: [{ role: 'user', content: 'Give me data' }],
          logger: testLogger,
        },
        outputSchema: { type: 'object' },
      }),
    ).rejects.toThrow('Failed to parse structured output as JSON')
  })

  it('throws on SDK error', async () => {
    mockSend = vi.fn().mockRejectedValueOnce(new Error('Server error'))

    const adapter = createAdapter()

    // The shared base re-throws the underlying error rather than wrapping it
    // with a "Structured output generation failed:" prefix — the prefix only
    // existed in the pre-migration OpenRouter adapter.
    await expect(
      adapter.structuredOutput({
        chatOptions: {
          threadId: 'thread-1',
          model: 'openai/gpt-4o-mini',
          messages: [{ role: 'user', content: 'Give me data' }],
          logger: testLogger,
        },
        outputSchema: { type: 'object' },
      }),
    ).rejects.toThrow('Server error')
  })

  it('throws a clear "no content" error when the response is empty', async () => {
    const nonStreamResponse = {
      choices: [
        {
          message: {
            content: '',
          },
        },
      ],
    }

    setupMockSdkClient([], nonStreamResponse)
    const adapter = createAdapter()

    // Empty content must surface as a distinct error so the actual failure
    // mode (the model returned no content) is visible in logs rather than
    // being masked by a misleading JSON-parse error on an empty string.
    await expect(
      adapter.structuredOutput({
        chatOptions: {
          threadId: 'thread-1',
          model: 'openai/gpt-4o-mini',
          messages: [{ role: 'user', content: 'Give me data' }],
          logger: testLogger,
        },
        outputSchema: { type: 'object' },
      }),
    ).rejects.toThrow('response contained no content')
  })
})

describe('OpenRouter modelOptions pass-through', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const minimalStreamChunks = [
    {
      id: 'chatcmpl-opts',
      model: 'openai/gpt-4o-mini',
      choices: [
        {
          delta: { content: 'ok' },
          finishReason: 'stop',
        },
      ],
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
    },
  ]

  it('forwards camelCase sampling options to the SDK request', async () => {
    setupMockSdkClient(minimalStreamChunks)
    const adapter = createAdapter()

    const modelOptions: OpenRouterTextModelOptions = {
      frequencyPenalty: 0.5,
      presencePenalty: 0.3,
      maxCompletionTokens: 2048,
      topLogprobs: 5,
      logitBias: { 123: -50 },
      logprobs: true,
      seed: 42,
      stop: ['END'],
      responseFormat: { type: 'json_object' },
    }

    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'test' }],
      modelOptions,
    })) {
      // consume
    }

    const [rawParams] = mockSend.mock.calls[0]!
    const params = rawParams.chatRequest
    expect(params.frequencyPenalty).toBe(0.5)
    expect(params.presencePenalty).toBe(0.3)
    expect(params.maxCompletionTokens).toBe(2048)
    expect(params.topLogprobs).toBe(5)
    expect(params.logitBias).toEqual({ 123: -50 })
    expect(params.logprobs).toBe(true)
    expect(params.seed).toBe(42)
    expect(params.stop).toEqual(['END'])
    expect(params.responseFormat).toEqual({ type: 'json_object' })
  })

  it('forwards temperature/topP/maxCompletionTokens from modelOptions', async () => {
    setupMockSdkClient(minimalStreamChunks)
    const adapter = createAdapter()

    // Sampling now flows exclusively through `modelOptions` using the SDK's
    // camelCase wire names — the root temperature/topP/maxTokens fields are no
    // longer read by the adapter.
    const modelOptions: OpenRouterTextModelOptions = {
      temperature: 0.1,
      topP: 0.5,
      maxCompletionTokens: 64,
    }

    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'test' }],
      modelOptions,
    })) {
      // consume
    }

    const [rawParams] = mockSend.mock.calls[0]!
    const params = rawParams.chatRequest
    expect(params.temperature).toBe(0.1)
    expect(params.topP).toBe(0.5)
    expect(params.maxCompletionTokens).toBe(64)
  })

  it('sends effort none for reasoning off (#1006)', async () => {
    setupMockSdkClient(minimalStreamChunks)
    const adapter = createOpenRouterText('deepseek/deepseek-v3.2', 'test-key')

    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'test' }],
      reasoning: 'off',
    })) {
      // consume
    }

    const [rawParams] = mockSend.mock.calls[0]!
    const params = rawParams.chatRequest
    expect(params.reasoning).toEqual({ effort: 'none' })

    const serialized = ChatRequest$outboundSchema.parse(params)
    expect(serialized.reasoning).toEqual({ effort: 'none' })
  })

  it('sends the level effort from chat({ reasoning })', async () => {
    setupMockSdkClient(minimalStreamChunks)
    const adapter = createOpenRouterText('openai/gpt-5.5', 'test-key')

    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'test' }],
      reasoning: 'xhigh',
    })) {
      // consume
    }

    const [rawParams] = mockSend.mock.calls[0]!
    expect(rawParams.chatRequest.reasoning).toEqual({ effort: 'xhigh' })
  })

  it('omits reasoning from the SDK request without a reasoning option (#1006)', async () => {
    setupMockSdkClient(minimalStreamChunks)
    const adapter = createAdapter()

    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'test' }],
    })) {
      // consume
    }

    const [rawParams] = mockSend.mock.calls[0]!
    const params = rawParams.chatRequest
    expect(params).not.toHaveProperty('reasoning')

    const serialized = ChatRequest$outboundSchema.parse(params)
    expect(serialized).not.toHaveProperty('reasoning')
  })

  it('uses variant only for the model suffix and never sends it in the request body', async () => {
    setupMockSdkClient(minimalStreamChunks)
    const adapter = createAdapter()

    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'test' }],
      modelOptions: {
        variant: 'free',
        temperature: 0.2,
      } as OpenRouterTextModelOptions,
    })) {
      // consume
    }

    const [rawParams] = mockSend.mock.calls[0]!
    const params = rawParams.chatRequest
    // `variant` is OpenRouter metadata used purely to build the model suffix;
    // it must not leak into the request body alongside the real sampling field.
    expect(params.model).toBe('openai/gpt-4o-mini:free')
    expect(params).not.toHaveProperty('variant')
    expect(params.temperature).toBe(0.2)
  })

  it('forwards common options (provider, plugins, etc.) to the SDK request', async () => {
    setupMockSdkClient(minimalStreamChunks)
    const adapter = createAdapter()

    const modelOptions: OpenRouterTextModelOptions = {
      provider: { order: ['openai'], allowFallbacks: false },
      plugins: [{ id: 'web', maxResults: 5 }],
      user: 'test-user-123',
      metadata: { env: 'test' },
      debug: { echoUpstreamBody: true },
      sessionId: 'session-abc',
    }

    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'test' }],
      modelOptions,
    })) {
      // consume
    }

    const [rawParams] = mockSend.mock.calls[0]!
    const params = rawParams.chatRequest
    expect(params.provider).toEqual({
      order: ['openai'],
      allowFallbacks: false,
    })
    expect(params.plugins).toEqual([{ id: 'web', maxResults: 5 }])
    expect(params.user).toBe('test-user-123')
    expect(params.metadata).toEqual({ env: 'test' })
    expect(params.debug).toEqual({ echoUpstreamBody: true })
    expect(params.sessionId).toBe('session-abc')
  })

  it('reads sampling from modelOptions; modelOptions is the sole sampling source', async () => {
    setupMockSdkClient(minimalStreamChunks)
    const adapter = createAdapter()

    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'test' }],
      // Root sampling fields no longer exist on TextOptions — only the
      // provider-native modelOptions values reach the request.
      modelOptions: {
        temperature: 0.9,
        topP: 0.1,
        maxCompletionTokens: 9999,
      } as OpenRouterTextModelOptions,
    })) {
      // consume
    }

    const [rawParams] = mockSend.mock.calls[0]!
    const params = rawParams.chatRequest
    expect(params.temperature).toBe(0.9)
    expect(params.topP).toBe(0.1)
    expect(params.maxCompletionTokens).toBe(9999)
  })

  it('does not forward root observability metadata to the request (#735)', async () => {
    setupMockSdkClient(minimalStreamChunks)
    const adapter = createAdapter()

    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'test' }],
      // Root `metadata` is observability-only (middleware, devtools, event
      // client) and may carry structured values; the SDK validates wire
      // `chatRequest.metadata` as `Record<string, string>`, so forwarding it
      // fails client-side Zod validation on every call.
      metadata: { tags: ['a', 'b'], prompt: { name: 'p', version: 1 } },
    })) {
      // consume
    }

    const [rawParams] = mockSend.mock.calls[0]!
    const params = rawParams.chatRequest
    expect(params).not.toHaveProperty('metadata')
  })

  it('root metadata does not clobber modelOptions.metadata (#735)', async () => {
    setupMockSdkClient(minimalStreamChunks)
    const adapter = createAdapter()

    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'test' }],
      metadata: { observationName: 'my-call' },
      // `modelOptions.metadata` is the typed home for OpenRouter wire
      // metadata; it must reach the request untouched even when root
      // observability metadata is also present.
      modelOptions: { metadata: { env: 'test' } } as OpenRouterTextModelOptions,
    })) {
      // consume
    }

    const [rawParams] = mockSend.mock.calls[0]!
    const params = rawParams.chatRequest
    expect(params.metadata).toEqual({ env: 'test' })
  })

  it('appends variant to model name instead of passing it as a separate property', async () => {
    setupMockSdkClient(minimalStreamChunks)
    const adapter = createAdapter()

    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'test' }],
      modelOptions: { variant: 'free' } as OpenRouterTextModelOptions,
    })) {
      // consume
    }

    const [rawParams] = mockSend.mock.calls[0]!
    const params = rawParams.chatRequest
    expect(params.model).toBe('openai/gpt-4o-mini:free')
  })

  it('forwards toolChoice to the SDK request', async () => {
    setupMockSdkClient(minimalStreamChunks)
    const adapter = createAdapter()

    const modelOptions: OpenRouterTextModelOptions = {
      toolChoice: 'required',
    }

    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'test' }],
      tools: [weatherTool],
      modelOptions,
    })) {
      // consume
    }

    const [rawParams] = mockSend.mock.calls[0]!
    const params = rawParams.chatRequest
    expect(params.toolChoice).toBe('required')
  })
})

describe('OpenRouter duplicate event prevention', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('does not emit duplicate TEXT_MESSAGE_END when SDK sends separate usage chunk with finishReason', async () => {
    // Real-world pattern: OpenAI-compatible APIs often send a finish chunk
    // followed by a separate usage-only chunk, both with finishReason set.
    const streamChunks = [
      {
        id: 'chatcmpl-dup',
        model: 'openai/gpt-4o-mini',
        choices: [{ delta: { content: 'Hello' }, finishReason: null }],
      },
      {
        id: 'chatcmpl-dup',
        model: 'openai/gpt-4o-mini',
        choices: [{ delta: {}, finishReason: 'stop' }],
      },
      {
        // Separate usage chunk — also has finishReason
        id: 'chatcmpl-dup',
        model: 'openai/gpt-4o-mini',
        choices: [{ delta: {}, finishReason: 'stop' }],
        usage: { promptTokens: 5, completionTokens: 1, totalTokens: 6 },
      },
    ]

    setupMockSdkClient(streamChunks)
    const adapter = createAdapter()
    const chunks: Array<AdapterYieldChunk> = []

    for await (const chunk of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini',
      messages: [{ role: 'user', content: 'Hello' }],
      logger: testLogger,
    })) {
      chunks.push(chunk)
    }

    const textEndChunks = chunks.filter((c) => c.type === 'TEXT_MESSAGE_END')
    expect(textEndChunks).toHaveLength(1)
  })

  it('does not emit duplicate RUN_FINISHED when SDK sends separate usage chunk with finishReason', async () => {
    const streamChunks = [
      {
        id: 'chatcmpl-dup',
        model: 'openai/gpt-4o-mini',
        choices: [{ delta: { content: 'Hello' }, finishReason: null }],
      },
      {
        id: 'chatcmpl-dup',
        model: 'openai/gpt-4o-mini',
        choices: [{ delta: {}, finishReason: 'stop' }],
      },
      {
        id: 'chatcmpl-dup',
        model: 'openai/gpt-4o-mini',
        choices: [{ delta: {}, finishReason: 'stop' }],
        usage: { promptTokens: 5, completionTokens: 1, totalTokens: 6 },
      },
    ]

    setupMockSdkClient(streamChunks)
    const adapter = createAdapter()
    const chunks: Array<AdapterYieldChunk> = []

    for await (const chunk of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini',
      messages: [{ role: 'user', content: 'Hello' }],
      logger: testLogger,
    })) {
      chunks.push(chunk)
    }

    const runFinishedChunks = chunks.filter((c) => c.type === 'RUN_FINISHED')
    expect(runFinishedChunks).toHaveLength(1)
  })

  it('preserves usage data from the second finishReason chunk', async () => {
    // When the first finish chunk has no usage but the second does,
    // the single RUN_FINISHED should carry the usage from the second chunk.
    const streamChunks = [
      {
        id: 'chatcmpl-dup',
        model: 'openai/gpt-4o-mini',
        choices: [{ delta: { content: 'Hi' }, finishReason: null }],
      },
      {
        id: 'chatcmpl-dup',
        model: 'openai/gpt-4o-mini',
        choices: [{ delta: {}, finishReason: 'stop' }],
        // No usage on first finish chunk
      },
      {
        id: 'chatcmpl-dup',
        model: 'openai/gpt-4o-mini',
        choices: [{ delta: {}, finishReason: 'stop' }],
        usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      },
    ]

    setupMockSdkClient(streamChunks)
    const adapter = createAdapter()
    const chunks: Array<AdapterYieldChunk> = []

    for await (const chunk of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini',
      messages: [{ role: 'user', content: 'Hi' }],
      logger: testLogger,
    })) {
      chunks.push(chunk)
    }

    const runFinished = chunks.filter((c) => c.type === 'RUN_FINISHED')
    expect(runFinished).toHaveLength(1)
    if (runFinished[0]?.type === 'RUN_FINISHED') {
      expect(runFinished[0].usage).toMatchObject({
        promptTokens: 10,
        completionTokens: 5,
        totalTokens: 15,
      })
    }
  })

  it('ensures TEXT_MESSAGE_END comes before RUN_FINISHED even with duplicate finishReason chunks', async () => {
    const streamChunks = [
      {
        id: 'chatcmpl-dup',
        model: 'openai/gpt-4o-mini',
        choices: [{ delta: { content: 'Hello' }, finishReason: null }],
      },
      {
        id: 'chatcmpl-dup',
        model: 'openai/gpt-4o-mini',
        choices: [{ delta: {}, finishReason: 'stop' }],
      },
      {
        id: 'chatcmpl-dup',
        model: 'openai/gpt-4o-mini',
        choices: [{ delta: {}, finishReason: 'stop' }],
        usage: { promptTokens: 5, completionTokens: 1, totalTokens: 6 },
      },
    ]

    setupMockSdkClient(streamChunks)
    const adapter = createAdapter()
    const chunks: Array<AdapterYieldChunk> = []

    for await (const chunk of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini',
      messages: [{ role: 'user', content: 'Hello' }],
      logger: testLogger,
    })) {
      chunks.push(chunk)
    }

    const eventTypes = chunks.map((c) => c.type)
    const textEndIndex = eventTypes.lastIndexOf('TEXT_MESSAGE_END' as any)
    const runFinishedIndex = eventTypes.lastIndexOf('RUN_FINISHED' as any)

    expect(textEndIndex).toBeGreaterThan(-1)
    expect(runFinishedIndex).toBeGreaterThan(-1)
    expect(textEndIndex).toBeLessThan(runFinishedIndex)
  })
})

describe('OpenRouter reasoning event consistency', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('emits exactly one REASONING_START and one REASONING_END for multi-delta reasoning', async () => {
    // When multiple reasoning deltas arrive, the adapter should emit a
    // single REASONING_START/REASONING_END pair — not one pair per delta.
    const streamChunks = [
      {
        id: 'chatcmpl-multi',
        model: 'openai/o1-preview',
        choices: [
          {
            delta: {
              reasoningDetails: [{ type: 'reasoning.text', text: 'Let me ' }],
            },
            finishReason: null,
          },
        ],
      },
      {
        id: 'chatcmpl-multi',
        model: 'openai/o1-preview',
        choices: [
          {
            delta: {
              reasoningDetails: [
                { type: 'reasoning.text', text: 'think about ' },
              ],
            },
            finishReason: null,
          },
        ],
      },
      {
        id: 'chatcmpl-multi',
        model: 'openai/o1-preview',
        choices: [
          {
            delta: {
              reasoningDetails: [{ type: 'reasoning.text', text: 'this...' }],
            },
            finishReason: null,
          },
        ],
      },
      {
        id: 'chatcmpl-multi',
        model: 'openai/o1-preview',
        choices: [
          {
            delta: { content: 'The answer is 42.' },
            finishReason: null,
          },
        ],
      },
      {
        id: 'chatcmpl-multi',
        model: 'openai/o1-preview',
        choices: [{ delta: {}, finishReason: 'stop' }],
        usage: { promptTokens: 20, completionTokens: 10, totalTokens: 30 },
      },
    ]

    setupMockSdkClient(streamChunks)
    const adapter = createAdapter()
    const chunks: Array<AdapterYieldChunk> = []

    for await (const chunk of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/o1-preview',
      messages: [{ role: 'user', content: 'What is the meaning of life?' }],
      logger: testLogger,
    })) {
      chunks.push(chunk)
    }

    const reasoningStart = chunks.filter((c) => c.type === 'REASONING_START')
    const reasoningEnd = chunks.filter((c) => c.type === 'REASONING_END')

    expect(reasoningStart).toHaveLength(1)
    expect(reasoningEnd).toHaveLength(1)
  })

  it('emits the spec REASONING_* lifecycle', async () => {
    // REASONING_START / REASONING_MESSAGE_* / REASONING_END are the only
    // reasoning events. Dropping any of them would silently break consumers.
    const streamChunks = [
      {
        id: 'r-1',
        model: 'openai/o1-preview',
        choices: [
          {
            delta: {
              reasoningDetails: [
                { type: 'reasoning.text', text: 'Thinking...' },
              ],
            },
            finishReason: null,
          },
        ],
      },
      {
        id: 'r-1',
        model: 'openai/o1-preview',
        choices: [
          {
            delta: {
              reasoningDetails: [{ type: 'reasoning.text', text: ' done.' }],
            },
            finishReason: null,
          },
        ],
      },
      {
        id: 'r-1',
        model: 'openai/o1-preview',
        choices: [{ delta: { content: 'Final answer.' }, finishReason: null }],
      },
      {
        id: 'r-1',
        model: 'openai/o1-preview',
        choices: [{ delta: {}, finishReason: 'stop' }],
      },
    ]

    setupMockSdkClient(streamChunks)
    const adapter = createAdapter()
    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/o1-preview',
      messages: [{ role: 'user', content: 'q' }],
      logger: testLogger,
    })) {
      chunks.push(chunk)
    }
    const types = chunks.map((c) => c.type)
    const reasoningStart = types.indexOf(EventType.REASONING_START)
    const reasoningMessageStart = types.indexOf(
      EventType.REASONING_MESSAGE_START,
    )
    const reasoningMessageContent = types.indexOf(
      EventType.REASONING_MESSAGE_CONTENT,
    )
    const reasoningMessageEnd = types.indexOf(EventType.REASONING_MESSAGE_END)
    const reasoningEnd = types.indexOf(EventType.REASONING_END)
    expect(reasoningStart).toBeGreaterThanOrEqual(0)
    expect(reasoningMessageStart).toBeGreaterThan(reasoningStart)
    expect(reasoningMessageContent).toBeGreaterThan(reasoningMessageStart)
    expect(reasoningMessageEnd).toBeGreaterThan(reasoningMessageContent)
    expect(reasoningEnd).toBeGreaterThan(reasoningMessageEnd)

    // Joining REASONING_MESSAGE_CONTENT deltas reproduces the full reasoning
    // text.
    const reasoningDeltas = chunks
      .filter(
        (
          c,
        ): c is Extract<
          AdapterYieldChunk,
          { type: 'REASONING_MESSAGE_CONTENT' }
        > => c.type === 'REASONING_MESSAGE_CONTENT',
      )
      .map((c) => c.delta)
      .join('')
    expect(reasoningDeltas).toBe('Thinking... done.')
  })

  it('reopens a fresh balanced reasoning lifecycle when reasoning interleaves with visible text (#2463)', async () => {
    const streamChunks = [
      {
        id: 'r-interleaved',
        model: 'openai/o1-preview',
        choices: [
          {
            delta: {
              reasoningDetails: [{ type: 'reasoning.text', text: 'Plan A' }],
            },
            finishReason: null,
          },
        ],
      },
      {
        id: 'r-interleaved',
        model: 'openai/o1-preview',
        choices: [{ delta: { content: 'one' }, finishReason: null }],
      },
      {
        id: 'r-interleaved',
        model: 'openai/o1-preview',
        choices: [
          {
            delta: {
              reasoningDetails: [{ type: 'reasoning.text', text: 'Check B' }],
            },
            finishReason: null,
          },
        ],
      },
      {
        id: 'r-interleaved',
        model: 'openai/o1-preview',
        choices: [{ delta: { content: 'two' }, finishReason: null }],
      },
      {
        id: 'r-interleaved',
        model: 'openai/o1-preview',
        choices: [{ delta: {}, finishReason: 'stop' }],
      },
    ]

    setupMockSdkClient(streamChunks)
    const adapter = createAdapter()
    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/o1-preview',
      messages: [{ role: 'user', content: 'q' }],
      logger: testLogger,
    })) {
      chunks.push(chunk)
    }

    // Verify balanced reasoning lifecycle: every REASONING_MESSAGE_CONTENT must
    // arrive while a reasoning block with that exact messageId is open, and
    // every block closes cleanly with a distinct ID.
    let activeReasoningId: string | undefined
    const openedIds: Array<string> = []
    const closedIds: Array<string> = []
    const seenReasoningDeltas: Array<{ id: string; delta: string }> = []

    for (const chunk of chunks) {
      if (chunk.type === EventType.REASONING_START) {
        expect(activeReasoningId).toBeUndefined()
        activeReasoningId = chunk.messageId
        openedIds.push(chunk.messageId)
      } else if (chunk.type === EventType.REASONING_MESSAGE_START) {
        expect(chunk.messageId).toBe(activeReasoningId)
      } else if (chunk.type === EventType.REASONING_MESSAGE_CONTENT) {
        expect(activeReasoningId).toBeDefined()
        expect(chunk.messageId).toBe(activeReasoningId)
        seenReasoningDeltas.push({ id: chunk.messageId, delta: chunk.delta })
      } else if (chunk.type === EventType.REASONING_MESSAGE_END) {
        expect(chunk.messageId).toBe(activeReasoningId)
      } else if (chunk.type === EventType.REASONING_END) {
        expect(chunk.messageId).toBe(activeReasoningId)
        closedIds.push(chunk.messageId)
        activeReasoningId = undefined
      }
    }

    expect(activeReasoningId).toBeUndefined()
    expect(openedIds).toHaveLength(2)
    expect(closedIds).toEqual(openedIds)
    expect(openedIds[0]).not.toBe(openedIds[1])
    expect(seenReasoningDeltas).toEqual([
      { id: openedIds[0], delta: 'Plan A' },
      { id: openedIds[1], delta: 'Check B' },
    ])

    // Visible text stays accumulated across the interleaved reasoning block.
    const textContents = chunks.filter(
      (
        c,
      ): c is Extract<
        AdapterYieldChunk,
        { type: EventType.TEXT_MESSAGE_CONTENT }
      > => c.type === EventType.TEXT_MESSAGE_CONTENT,
    )
    expect(textContents.map((c) => c.delta)).toEqual(['one', 'two'])
    expect(textContents.map((c) => c.content)).toEqual(['one', 'onetwo'])
    expect(
      chunks.filter((c) => c.type === EventType.TEXT_MESSAGE_START),
    ).toHaveLength(1)
    expect(
      chunks.filter((c) => c.type === EventType.TEXT_MESSAGE_END),
    ).toHaveLength(1)

    // Fold through chat() + StreamProcessor and verify visible text is not
    // duplicated across the interleaved thinking boundary.
    setupMockSdkClient(streamChunks)
    const processor = new StreamProcessor()
    for await (const chunk of chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'q' }],
      stream: true,
    })) {
      processor.processChunk(chunk)
    }
    const assistant = processor
      .getMessages()
      .find((m) => m.role === 'assistant')
    expect(assistant).toBeDefined()
    expect(assistant!.parts).toEqual([
      { type: 'thinking', content: 'Plan A' },
      { type: 'text', content: 'one' },
      { type: 'thinking', content: 'Check B' },
      { type: 'text', content: 'two' },
    ])
    expect(processor.getState().content).toBe('onetwo')
  })

  it('closes a trailing reasoning block that arrives after visible text (#2463)', async () => {
    const streamChunks = [
      {
        id: 'r-trailing',
        model: 'openai/o1-preview',
        choices: [
          {
            delta: {
              reasoningDetails: [{ type: 'reasoning.text', text: 'Plan A' }],
            },
            finishReason: null,
          },
        ],
      },
      {
        id: 'r-trailing',
        model: 'openai/o1-preview',
        choices: [{ delta: { content: 'one' }, finishReason: null }],
      },
      {
        id: 'r-trailing',
        model: 'openai/o1-preview',
        choices: [
          {
            delta: {
              reasoningDetails: [{ type: 'reasoning.text', text: 'Check B' }],
            },
            finishReason: null,
          },
        ],
      },
      {
        id: 'r-trailing',
        model: 'openai/o1-preview',
        choices: [{ delta: {}, finishReason: 'stop' }],
      },
    ]

    setupMockSdkClient(streamChunks)
    const adapter = createAdapter()
    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/o1-preview',
      messages: [{ role: 'user', content: 'q' }],
      logger: testLogger,
    })) {
      chunks.push(chunk)
    }

    const starts = chunks.filter((c) => c.type === EventType.REASONING_START)
    const ends = chunks.filter((c) => c.type === EventType.REASONING_END)
    expect(starts).toHaveLength(2)
    expect(ends).toHaveLength(2)
    expect(starts[0]!.messageId).not.toBe(starts[1]!.messageId)
    expect(ends.map((c) => c.messageId)).toEqual(starts.map((c) => c.messageId))
    expect(chunks.at(-1)?.type).toBe(EventType.RUN_FINISHED)
  })
})

describe('OpenRouter SDK constructor wiring', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    lastOpenRouterConfig = undefined
  })

  it('forwards app-attribution headers (httpReferer, appTitle) to the SDK constructor', () => {
    void createOpenRouterText('openai/gpt-4o-mini', 'test-key', {
      httpReferer: 'https://app.example.com',
      appTitle: 'TestApp',
    } as any)
    expect(lastOpenRouterConfig).toBeDefined()
    expect(lastOpenRouterConfig.apiKey).toBe('test-key')
    expect(lastOpenRouterConfig.httpReferer).toBe('https://app.example.com')
    expect(lastOpenRouterConfig.appTitle).toBe('TestApp')
  })

  it('forwards serverURL overrides to the SDK constructor', () => {
    void createOpenRouterText('openai/gpt-4o-mini', 'test-key', {
      serverURL: 'https://custom.example.com/api/v1',
    } as any)
    expect(lastOpenRouterConfig.serverURL).toBe(
      'https://custom.example.com/api/v1',
    )
  })

  it('keeps retryCodes out of the SDK constructor config', () => {
    void createOpenRouterText('openai/gpt-4o-mini', 'test-key', {
      retryCodes: ['429'],
    })
    expect(lastOpenRouterConfig).not.toHaveProperty('retryCodes')
  })
})

describe('OpenRouter stream_options conversion', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('converts include_usage to includeUsage so the SDK preserves it', async () => {
    const streamChunks = [
      {
        id: 'x',
        model: 'openai/gpt-4o-mini',
        choices: [{ delta: { content: 'hi' }, finishReason: 'stop' }],
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      },
    ]
    setupMockSdkClient(streamChunks)
    const adapter = createAdapter()

    for await (const _ of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini',
      messages: [{ role: 'user', content: 'hi' }],
      logger: testLogger,
    })) {
      // consume
    }

    const [rawParams] = mockSend.mock.calls[0]!
    const params = rawParams.chatRequest
    // The SDK's outbound Zod schema strips unknown keys. Without the
    // include_usage → includeUsage rename, the camelCase key would survive
    // here but the wire-format serialisation would drop it entirely.
    expect(params.streamOptions).toBeDefined()
    expect(params.streamOptions.includeUsage).toBe(true)
    expect(params.streamOptions).not.toHaveProperty('include_usage')

    const serialized = ChatRequest$outboundSchema.parse(params)
    expect((serialized as any).stream_options).toEqual({ include_usage: true })
  })

  it('respects an explicit includeUsage false override', async () => {
    setupMockSdkClient([
      {
        id: 'x',
        model: 'anthropic/claude-sonnet-4.5',
        choices: [{ delta: { content: 'hi' }, finishReason: 'stop' }],
      },
    ])
    const adapter = createAdapter()

    for await (const _ of adapter.chatStream({
      threadId: 'thread-1',
      model: 'anthropic/claude-sonnet-4.5',
      messages: [{ role: 'user', content: 'hi' }],
      modelOptions: { streamOptions: { includeUsage: false } },
      logger: testLogger,
    })) {
      // consume
    }

    const [rawParams] = mockSend.mock.calls[0]!
    // The SDK sends JSON.stringify of the outbound schema result.
    const body = JSON.parse(
      JSON.stringify(ChatRequest$outboundSchema.parse(rawParams.chatRequest)),
    )
    expect(body).not.toHaveProperty('stream_options')
  })

  it('propagates the abort signal to the SDK call', async () => {
    setupMockSdkClient([
      {
        id: 'x',
        model: 'openai/gpt-4o-mini',
        choices: [{ delta: { content: 'hi' }, finishReason: 'stop' }],
      },
    ])
    const adapter = createAdapter()
    const controller = new AbortController()

    for await (const _ of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini',
      messages: [{ role: 'user', content: 'hi' }],
      logger: testLogger,
      request: { signal: controller.signal } as any,
    })) {
      // consume
    }

    // The second argument to the SDK call must carry the signal so
    // user-initiated aborts actually reach the SDK rather than letting the
    // request continue burning tokens silently.
    const [, options] = mockSend.mock.calls[0]!
    expect(options.signal).toBe(controller.signal)
  })

  it('forwards caller-supplied request headers to the SDK call', async () => {
    setupMockSdkClient([
      {
        id: 'x',
        model: 'openai/gpt-4o-mini',
        choices: [{ delta: { content: 'hi' }, finishReason: 'stop' }],
      },
    ])
    const adapter = createAdapter()
    const headers = {
      'X-Trace-Id': 'trace-123',
      'X-End-User': 'user-abc',
    }

    for await (const _ of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini',
      messages: [{ role: 'user', content: 'hi' }],
      logger: testLogger,
      request: { headers } as any,
    })) {
      // consume
    }

    // Custom tracing / end-user identifiers passed via options.request.headers
    // must reach the SDK — otherwise observability tags are silently dropped
    // only for OpenRouter while other providers preserve them.
    const [, options] = mockSend.mock.calls[0]!
    expect(options.headers).toEqual(headers)
  })

  // The SDK only reads `retryCodes` per call (default `['5XX']`), so a
  // configured `retryCodes` must reach every `chat.send` call site or 429s
  // are never retried.
  it('forwards configured retryCodes to the SDK call on chatStream', async () => {
    setupMockSdkClient([
      {
        id: 'x',
        model: 'openai/gpt-4o-mini',
        choices: [{ delta: { content: 'hi' }, finishReason: 'stop' }],
      },
    ])
    const adapter = createOpenRouterText('openai/gpt-4o-mini', 'test-key', {
      retryCodes: ['429', '5XX'],
    })

    for await (const _ of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini',
      messages: [{ role: 'user', content: 'hi' }],
      logger: testLogger,
    })) {
      // consume
    }

    const [, options] = mockSend.mock.calls[0]!
    expect(options.retryCodes).toEqual(['429', '5XX'])
  })

  it('forwards configured retryCodes to the SDK call on structuredOutput', async () => {
    setupMockSdkClient([], {
      choices: [{ message: { content: '{"ok":true}' } }],
    })
    const adapter = createOpenRouterText('openai/gpt-4o-mini', 'test-key', {
      retryCodes: ['429', '5XX'],
    })

    await adapter.structuredOutput({
      chatOptions: {
        threadId: 'thread-1',
        model: 'openai/gpt-4o-mini',
        messages: [{ role: 'user', content: 'hi' }],
        logger: testLogger,
      },
      outputSchema: { type: 'object' },
    })

    const [, options] = mockSend.mock.calls[0]!
    expect(options.retryCodes).toEqual(['429', '5XX'])
  })

  it('forwards configured retryCodes to the SDK call on structuredOutputStream', async () => {
    setupMockSdkClient([
      {
        id: 'x',
        model: 'openai/gpt-4o-mini',
        choices: [{ delta: { content: '{"ok":true}' }, finishReason: 'stop' }],
      },
    ])
    const adapter = createOpenRouterText('openai/gpt-4o-mini', 'test-key', {
      retryCodes: ['429', '5XX'],
    })

    for await (const _ of adapter.structuredOutputStream({
      chatOptions: {
        threadId: 'thread-1',
        model: 'openai/gpt-4o-mini',
        messages: [{ role: 'user', content: 'hi' }],
        logger: testLogger,
      },
      outputSchema: { type: 'object' },
    })) {
      // consume
    }

    const [, options] = mockSend.mock.calls[0]!
    expect(options.retryCodes).toEqual(['429', '5XX'])
  })

  it('omits retryCodes from the SDK call when not configured', async () => {
    setupMockSdkClient([
      {
        id: 'x',
        model: 'openai/gpt-4o-mini',
        choices: [{ delta: { content: 'hi' }, finishReason: 'stop' }],
      },
    ])
    const adapter = createAdapter()

    for await (const _ of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini',
      messages: [{ role: 'user', content: 'hi' }],
      logger: testLogger,
    })) {
      // consume
    }

    const [, options] = mockSend.mock.calls[0]!
    expect(options).not.toHaveProperty('retryCodes')
  })

  it('maps RequestAbortedError from the SDK to RUN_ERROR with code: aborted', async () => {
    const abortErr = Object.assign(new Error('Request aborted by client'), {
      name: 'RequestAbortedError',
    })
    mockSend = vi.fn().mockRejectedValueOnce(abortErr)
    const adapter = createAdapter()
    const chunks: Array<AdapterYieldChunk> = []

    for await (const chunk of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini',
      messages: [{ role: 'user', content: 'hi' }],
      logger: testLogger,
    })) {
      chunks.push(chunk)
    }

    const runErr = chunks.find((c) => c.type === 'RUN_ERROR')
    expect(runErr).toBeDefined()
    if (runErr?.type === 'RUN_ERROR') {
      expect(runErr.error?.code).toBe('aborted')
      expect(runErr.error?.message).toBe('Request aborted')
    }
  })
})

describe('OpenRouter convertMessage fail-loud guards', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('surfaces empty user-message guard as RUN_ERROR (no paid request)', async () => {
    setupMockSdkClient([])
    const adapter = createAdapter()

    // mapOptionsToRequest runs inside chatStream's try block, so the
    // fail-loud guard surfaces as a RUN_ERROR event instead of an iterator
    // throw — uniform error contract for callers, and we still never make a
    // paid request with an empty user message.
    const events: Array<AdapterYieldChunk> = []
    for await (const evt of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini',
      messages: [{ role: 'user', content: '' }],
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
    expect(runError!.message).toMatch(/empty text content/i)
    expect(mockSend).not.toHaveBeenCalled()
  })

  it('surfaces unsupported content-part guard as RUN_ERROR (no paid request)', async () => {
    setupMockSdkClient([])
    const adapter = createAdapter()

    const events: Array<AdapterYieldChunk> = []
    for await (const evt of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini',
      messages: [
        {
          role: 'user',
          content: [{ type: 'mystery-type' as any, content: 'x' } as any],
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
    expect(runError!.message).toMatch(/unsupported content part/i)
    expect(mockSend).not.toHaveBeenCalled()
  })

  it('stringifies object-shaped assistant toolCalls.function.arguments', async () => {
    setupMockSdkClient([
      {
        id: 'x',
        model: 'openai/gpt-4o-mini',
        choices: [{ delta: { content: 'ok' }, finishReason: 'stop' }],
      },
    ])
    const adapter = createAdapter()

    for await (const _ of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini',
      messages: [
        { role: 'user', content: 'hi' },
        {
          role: 'assistant',
          content: null,
          toolCalls: [
            {
              id: 'call_1',
              type: 'function',
              function: {
                name: 'lookup_weather',
                // Object args from a prior parsed turn — SDK expects string.
                arguments: { location: 'Berlin' } as any,
              },
            },
          ],
        },
        { role: 'tool', toolCallId: 'call_1', content: '{"temp":72}' },
      ],
      logger: testLogger,
    })) {
      // consume
    }

    const [rawParams] = mockSend.mock.calls[0]!
    const assistantMsg = rawParams.chatRequest.messages.find(
      (m: any) => m.role === 'assistant',
    )
    expect(assistantMsg).toBeDefined()
    const args = assistantMsg.toolCalls[0].function.arguments
    expect(typeof args).toBe('string')
    expect(JSON.parse(args)).toEqual({ location: 'Berlin' })
  })

  it('extracts text from array-shaped assistant content instead of JSON-stringifying parts', async () => {
    setupMockSdkClient([
      {
        id: 'x',
        model: 'openai/gpt-4o-mini',
        choices: [{ delta: { content: 'ok' }, finishReason: 'stop' }],
      },
    ])
    const adapter = createAdapter()

    for await (const _ of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini',
      messages: [
        { role: 'user', content: 'first' },
        {
          role: 'assistant',
          // Multi-part assistant content from a prior turn. The base extracts
          // joined text; the OpenRouter override must do the same instead of
          // JSON-stringifying the parts into the next-turn prompt.
          content: [
            { type: 'text', content: 'hello ' },
            { type: 'text', content: 'world' },
          ],
        },
        { role: 'user', content: 'second' },
      ],
      logger: testLogger,
    })) {
      // consume
    }

    const [rawParams] = mockSend.mock.calls[0]!
    const assistantMsg = rawParams.chatRequest.messages.find(
      (m: any) => m.role === 'assistant',
    )
    expect(assistantMsg).toBeDefined()
    expect(assistantMsg.content).toBe('hello world')
  })

  it('extracts text from array-shaped tool message content instead of JSON-stringifying parts', async () => {
    setupMockSdkClient([
      {
        id: 'x',
        model: 'openai/gpt-4o-mini',
        choices: [{ delta: { content: 'ok' }, finishReason: 'stop' }],
      },
    ])
    const adapter = createAdapter()

    for await (const _ of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini',
      messages: [
        { role: 'user', content: 'hi' },
        {
          role: 'assistant',
          content: null,
          toolCalls: [
            {
              id: 'call_1',
              type: 'function',
              function: {
                name: 'lookup_weather',
                arguments: '{"location":"Berlin"}',
              },
            },
          ],
        },
        {
          role: 'tool',
          toolCallId: 'call_1',
          // Structured tool result content. The adapter must extract the
          // text rather than JSON-stringifying the parts; otherwise the
          // model would see the literal `[{"type":"text","content":"..."}]`
          // shape on its next turn instead of the actual tool output.
          content: [
            { type: 'text', content: '{"temp":' },
            { type: 'text', content: '72}' },
          ],
        },
      ],
      logger: testLogger,
    })) {
      // consume
    }

    const [rawParams] = mockSend.mock.calls[0]!
    const toolMsg = rawParams.chatRequest.messages.find(
      (m: any) => m.role === 'tool',
    )
    expect(toolMsg).toBeDefined()
    expect(toolMsg.content).toBe('{"temp":72}')
    expect(toolMsg.content).not.toContain('"type":"text"')
  })

  it('emits content: null (not undefined) for assistant messages with only tool calls', async () => {
    setupMockSdkClient([
      {
        id: 'x',
        model: 'openai/gpt-4o-mini',
        choices: [{ delta: { content: 'ok' }, finishReason: 'stop' }],
      },
    ])
    const adapter = createAdapter()

    for await (const _ of adapter.chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini',
      messages: [
        { role: 'user', content: 'hi' },
        {
          role: 'assistant',
          content: null,
          toolCalls: [
            {
              id: 'call_1',
              type: 'function',
              function: {
                name: 'lookup_weather',
                arguments: '{"location":"Berlin"}',
              },
            },
          ],
        },
        { role: 'tool', toolCallId: 'call_1', content: '{"temp":72}' },
      ],
      logger: testLogger,
    })) {
      // consume
    }

    const [rawParams] = mockSend.mock.calls[0]!
    const assistantMsg = rawParams.chatRequest.messages.find(
      (m: any) => m.role === 'assistant',
    )
    expect(assistantMsg).toBeDefined()
    // Strictly null — the OpenAI Chat Completions contract documents `null`
    // for tool-call-only assistant messages, and the SDK's Zod schema may
    // strip `undefined` entirely.
    expect(assistantMsg.content).toBeNull()
  })
})

describe('OpenRouter cost tracking', () => {
  // OpenRouter sends final token usage (and cost) on a trailing chunk whose
  // `choices` is empty, arriving AFTER the finishReason chunk. The adapter
  // defers RUN_FINISHED until the stream drains so this chunk is captured.
  const baseStream = (
    usage: Record<string, unknown>,
  ): Array<Record<string, unknown>> => [
    {
      id: 'chatcmpl-cost',
      model: 'openai/gpt-4o-mini',
      choices: [{ delta: { content: 'Hi' }, finishReason: null }],
    },
    {
      id: 'chatcmpl-cost',
      model: 'openai/gpt-4o-mini',
      choices: [{ delta: {}, finishReason: 'stop' }],
    },
    {
      id: 'chatcmpl-cost',
      model: 'openai/gpt-4o-mini',
      choices: [],
      usage,
    },
  ]

  const runFinished = async (usage: Record<string, unknown>) => {
    setupMockSdkClient(baseStream(usage))
    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of chat({
      threadId: 'thread-1',
      adapter: createAdapter(),
      messages: [{ role: 'user', content: 'Hi' }],
    })) {
      chunks.push(chunk)
    }
    return chunks.find((c) => c.type === 'RUN_FINISHED')
  }

  it('forwards cost and costDetails from the trailing usage chunk', async () => {
    // The cost details mirror the full shape the @openrouter/sdk parser emits
    // (camelCased), not a partial one the real parser would reject.
    const runFinishedChunk = await runFinished({
      promptTokens: 5,
      completionTokens: 2,
      totalTokens: 7,
      cost: 0.0042,
      costDetails: {
        upstreamInferenceCompletionsCost: 0.0026,
        upstreamInferenceCost: 0.0038,
        upstreamInferencePromptCost: 0.0012,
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

  it('preserves cost === 0', async () => {
    const runFinishedChunk = await runFinished({
      promptTokens: 5,
      completionTokens: 2,
      totalTokens: 7,
      cost: 0,
    })
    expect(
      runFinishedChunk?.type === 'RUN_FINISHED' && runFinishedChunk.usage,
    ).toMatchObject({ cost: 0 })
  })

  it('omits cost when the provider does not report it', async () => {
    const runFinishedChunk = await runFinished({
      promptTokens: 5,
      completionTokens: 2,
      totalTokens: 7,
    })
    expect(runFinishedChunk?.type).toBe('RUN_FINISHED')
    if (runFinishedChunk?.type === 'RUN_FINISHED') {
      expect(runFinishedChunk.usage).toMatchObject({ totalTokens: 7 })
      expect(runFinishedChunk.usage).not.toHaveProperty('cost')
      expect(runFinishedChunk.usage).not.toHaveProperty('costDetails')
    }
  })

  it('does not break streaming on a malformed cost (cost omitted)', async () => {
    const runFinishedChunk = await runFinished({
      promptTokens: 5,
      completionTokens: 2,
      totalTokens: 7,
      cost: 'not-a-number',
    })
    expect(runFinishedChunk?.type).toBe('RUN_FINISHED')
    if (runFinishedChunk?.type === 'RUN_FINISHED') {
      expect(runFinishedChunk.usage).not.toHaveProperty('cost')
    }
  })
})

describe('structured output usage on interrupted streams', () => {
  it.each(['Error', 'AbortError', 'RequestAbortedError'])(
    '%s preserves only received usage',
    async (name) => {
      for (const hasUsage of [false, true]) {
        const providerUsage = {
          promptTokens: 10,
          completionTokens: 50,
          totalTokens: 60,
          cost: 0.002,
        }
        const closed = vi.fn()
        mockSend = vi.fn().mockResolvedValue({
          async *[Symbol.asyncIterator]() {
            try {
              if (hasUsage)
                yield {
                  id: 'gen-test',
                  model: 'openai/gpt-4o-mini',
                  choices: [],
                  usage: providerUsage,
                }
              throw Object.assign(new Error('stream interrupted'), { name })
            } finally {
              closed()
            }
          },
        })
        const chunks: Array<AdapterYieldChunk> = []
        for await (const chunk of createAdapter().structuredOutputStream({
          chatOptions: {
            threadId: 'thread-1',
            model: 'openai/gpt-4o-mini',
            messages: [{ role: 'user', content: 'Return JSON.' }],
            logger: testLogger,
          },
          outputSchema: { type: 'object' },
        })) {
          chunks.push(chunk)
        }
        const terminal = chunks.at(-1)
        expect(terminal).toMatchObject({
          type: 'RUN_ERROR',
          message: name === 'Error' ? 'stream interrupted' : 'Request aborted',
        })
        if (name !== 'Error')
          expect(terminal).toMatchObject({ code: 'aborted' })
        if (hasUsage) expect(terminal).toMatchObject({ usage: providerUsage })
        else expect(terminal).not.toHaveProperty('usage')
        expect(
          chunks.filter((chunk) => chunk.type === 'RUN_FINISHED'),
        ).toHaveLength(0)
        expect(chunks.filter((chunk) => 'usage' in chunk)).toHaveLength(
          hasUsage ? 1 : 0,
        )
        expect(closed).toHaveBeenCalledOnce()
      }
    },
  )
})

describe('OpenRouter finish reasons', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  async function finishWith(finishReason: string) {
    setupMockSdkClient([
      {
        id: 'chatcmpl-finish',
        model: 'openai/gpt-4o-mini',
        choices: [{ delta: { content: 'Hello' }, finishReason: null }],
      },
      {
        id: 'chatcmpl-finish',
        model: 'openai/gpt-4o-mini',
        choices: [{ delta: {}, finishReason }],
      },
    ])
    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of createAdapter().chatStream({
      threadId: 'thread-1',
      model: 'openai/gpt-4o-mini',
      messages: [{ role: 'user', content: 'Hello' }],
      logger: testLogger,
    })) {
      chunks.push(chunk)
    }
    return chunks
  }

  it('reports an unknown finish reason as RUN_ERROR', async () => {
    const chunks = await finishWith('unexpected_reason')
    expect(chunks.at(-1)).toMatchObject({
      type: 'RUN_ERROR',
      message: 'Provider finish_reason: unexpected_reason',
    })
    expect(chunks.map((chunk) => chunk.type)).not.toContain('RUN_FINISHED')
  })

  it.each(['content_filter', 'error'])(
    'keeps %s as a content_filter finish',
    async (finishReason) => {
      const chunks = await finishWith(finishReason)
      expect(chunks.at(-1)).toMatchObject({
        type: 'RUN_FINISHED',
        finishReason: 'content_filter',
      })
    },
  )
})

describe('OpenRouter stream termination', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('reports an early SSE EOF after content as a run error', async () => {
    setupMockSdkClient([
      {
        id: 'chatcmpl-cut',
        model: 'openai/gpt-4o-mini',
        choices: [
          { delta: { content: 'half a sentence' }, finishReason: null },
        ],
      },
    ])

    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of chat({
      threadId: 'thread-cut',
      adapter: createAdapter(),
      messages: [{ role: 'user', content: 'Say hello' }],
    })) {
      chunks.push(chunk)
    }

    expect(
      chunks.filter((c) => c.type === EventType.TEXT_MESSAGE_CONTENT),
    ).toHaveLength(1)
    expect(
      chunks.filter((c) => c.type === EventType.TEXT_MESSAGE_END),
    ).toHaveLength(1)
    expect(chunks.some((c) => c.type === EventType.RUN_FINISHED)).toBe(false)
    expect(chunks.at(-1)).toMatchObject({
      type: EventType.RUN_ERROR,
      code: 'incomplete-stream',
    })
  })

  it('keeps a usage-only tail with no finish reason as RUN_FINISHED', async () => {
    setupMockSdkClient([
      {
        id: 'chatcmpl-usage',
        model: 'openai/gpt-4o-mini',
        choices: [{ delta: { content: 'hello' }, finishReason: null }],
      },
      {
        id: 'chatcmpl-usage',
        model: 'openai/gpt-4o-mini',
        choices: [],
        usage: { promptTokens: 3, completionTokens: 1, totalTokens: 4 },
      },
    ])

    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of chat({
      threadId: 'thread-usage',
      adapter: createAdapter(),
      messages: [{ role: 'user', content: 'Say hello' }],
    })) {
      chunks.push(chunk)
    }

    expect(chunks.some((c) => c.type === EventType.RUN_ERROR)).toBe(false)
    expect(chunks.at(-1)?.type).toBe(EventType.RUN_FINISHED)
  })

  it('reports an empty stream as a run error instead of no events', async () => {
    setupMockSdkClient([])

    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of chat({
      threadId: 'thread-empty',
      adapter: createAdapter(),
      messages: [{ role: 'user', content: 'Say hello' }],
    })) {
      chunks.push(chunk)
    }

    expect(chunks.map((c) => c.type)).toEqual([
      EventType.RUN_STARTED,
      EventType.RUN_ERROR,
    ])
    const error = chunks[1]
    expect(error).toMatchObject({
      type: EventType.RUN_ERROR,
      code: 'incomplete-stream',
    })
    if (error?.type !== EventType.RUN_ERROR) {
      throw new Error('missing RUN_ERROR')
    }
    expect(error.runId ?? error.metadata?.tanstack?.runId).toEqual(
      expect.any(String),
    )
  })
})

describe('OpenRouter refusals', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const refusalChunks = [
    {
      id: 'chatcmpl-refusal',
      model: 'openai/gpt-4o-mini',
      choices: [{ delta: { refusal: "I can't " }, finishReason: null }],
    },
    {
      id: 'chatcmpl-refusal',
      model: 'openai/gpt-4o-mini',
      choices: [
        { delta: { refusal: 'help with that.' }, finishReason: 'stop' },
      ],
    },
  ]
  const chatOptions = {
    threadId: 'thread-1',
    model: 'openai/gpt-4o-mini',
    messages: [{ role: 'user' as const, content: 'Hello' }],
    logger: testLogger,
  }
  const outputSchema = {
    type: 'object',
    properties: { title: { type: 'string' } },
    required: ['title'],
  }

  it('reports a chat stream refusal as RUN_ERROR', async () => {
    setupMockSdkClient(refusalChunks)
    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of createAdapter().chatStream(chatOptions)) {
      chunks.push(chunk)
    }
    expect(chunks.at(-1)).toMatchObject({
      type: 'RUN_ERROR',
      message: "I can't help with that.",
      code: 'refusal',
    })
    expect(chunks.map((chunk) => chunk.type)).not.toContain('RUN_FINISHED')
  })

  it('reports a structured output stream refusal as RUN_ERROR', async () => {
    setupMockSdkClient(refusalChunks)
    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of createAdapter().structuredOutputStream({
      chatOptions,
      outputSchema,
    })) {
      chunks.push(chunk)
    }
    expect(chunks.at(-1)).toMatchObject({
      type: 'RUN_ERROR',
      message: "Model refused: I can't help with that.",
      code: 'refusal',
    })
  })

  const refusalUsage = {
    promptTokens: 10,
    completionTokens: 5,
    totalTokens: 15,
  }
  const partialRefusal = {
    id: 'chatcmpl-refusal',
    model: 'openai/gpt-4o-mini',
    choices: [{ delta: { refusal: 'No.' }, finishReason: null }],
    usage: refusalUsage,
  }
  const partialAnswer = {
    ...partialRefusal,
    choices: [{ delta: { content: 'Hi' }, finishReason: null }],
  }

  const streams = [
    {
      path: 'chatStream',
      refusalMessage: 'No.',
      run: () => createAdapter().chatStream(chatOptions),
    },
    {
      path: 'structuredOutputStream',
      refusalMessage: 'Model refused: No.',
      run: () =>
        createAdapter().structuredOutputStream({ chatOptions, outputSchema }),
    },
  ]

  /** Sends `chunk`, then ends the stream or throws `error`. */
  async function terminalAfter(
    chunk: typeof partialRefusal | typeof partialAnswer,
    run: () => AsyncIterable<AdapterYieldChunk>,
    error?: Error,
  ) {
    mockSend = vi.fn().mockResolvedValue({
      async *[Symbol.asyncIterator]() {
        yield chunk
        if (error) throw error
      },
    })
    const chunks: Array<AdapterYieldChunk> = []
    for await (const event of run()) chunks.push(event)
    const terminals = chunks.filter(
      ({ type }) => type === 'RUN_ERROR' || type === 'RUN_FINISHED',
    )
    expect(terminals).toHaveLength(1)
    return terminals[0]
  }

  describe.each(streams)('$path cut off', ({ run, refusalMessage }) => {
    it.each([
      ['the stream fails', new Error('socket hang up')],
      ['the stream ends without a finish reason', undefined],
    ])('keeps the refusal when %s', async (_case, error) => {
      const terminal = await terminalAfter(partialRefusal, run, error)
      expect(terminal).toMatchObject({
        type: 'RUN_ERROR',
        message: refusalMessage,
        code: 'refusal',
        usage: refusalUsage,
        error: { message: refusalMessage, code: 'refusal' },
      })
    })

    it.each(['AbortError', 'RequestAbortedError'])(
      'reports a caller abort (%s) after a refusal as aborted',
      async (name) => {
        const abort = Object.assign(new Error('stopped'), { name })
        const terminal = await terminalAfter(partialRefusal, run, abort)
        expect(terminal).toMatchObject({ type: 'RUN_ERROR', code: 'aborted' })
      },
    )

    it('keeps the stream error when the model did not refuse', async () => {
      const failure = Object.assign(new Error('socket hang up'), {
        code: 'ECONNRESET',
      })
      const terminal = await terminalAfter(partialAnswer, run, failure)
      expect(terminal).toMatchObject({
        type: 'RUN_ERROR',
        message: 'socket hang up',
        code: 'ECONNRESET',
        usage: refusalUsage,
      })
    })
  })

  it('keeps the refusal when the provider sends an error chunk', async () => {
    setupMockSdkClient([
      partialRefusal,
      { ...partialRefusal, choices: [], error: { code: 502, message: 'Bad' } },
    ])
    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of createAdapter().chatStream(chatOptions)) {
      chunks.push(chunk)
    }
    expect(chunks.at(-1)).toMatchObject({
      type: 'RUN_ERROR',
      message: 'No.',
      code: 'refusal',
    })
    expect(chunks.at(-1)).not.toHaveProperty('retryAfterMs')
  })

  it('rejects a non-streaming structured output refusal', async () => {
    setupMockSdkClient([], {
      choices: [
        {
          message: { content: null, refusal: 'No.' },
          finishReason: 'stop',
        },
      ],
    })
    await expect(
      createAdapter().structuredOutput({ chatOptions, outputSchema }),
    ).rejects.toMatchObject({
      message: 'Model refused to respond: No.',
      code: 'refusal',
    })
  })
})
