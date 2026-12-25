import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { OpenAIBaseChatCompletionsTextAdapter } from '../src/adapters/chat-completions-text'
import OpenAI from 'openai'
import { EventType } from '@tanstack/ai'
import type { AdapterYieldChunk, Tool } from '@tanstack/ai'
import { resolveDebugOption } from '@tanstack/ai/adapter-internals'

const testLogger = resolveDebugOption(false)

/**
 * Signature of the OpenAI SDK's `chat.completions.create`. We could mirror
 * the SDK type directly via `OpenAI.Chat.Completions['create']`, but the
 * union of streaming / non-streaming overloads is awkward to instantiate
 * with `mockImplementation`. A narrowed signature that accepts the request
 * params + request options and returns `unknown` is enough for the test —
 * actual return shapes are validated by the AG-UI events emitted from the
 * adapter, not by SDK type structural checks.
 */
type MockChatCompletionCreate = (
  params: OpenAI.Chat.Completions.ChatCompletionCreateParams,
  options?: OpenAI.RequestOptions,
) => unknown

// Declare mockCreate at module level
let mockCreate: ReturnType<typeof vi.fn<MockChatCompletionCreate>>

/**
 * Build a real `OpenAI` SDK client and monkey-patch its
 * `chat.completions.create` to forward to the module-level `mockCreate`.
 * Going through a real `new OpenAI(...)` instance keeps the field type
 * exactly `OpenAI` — no `as unknown as OpenAI` cast — and still lets tests
 * reassign `mockCreate` between cases because the patched method looks it
 * up at call time.
 */
function makeStubClient(): OpenAI {
  const client = new OpenAI({ apiKey: 'test-api-key' })
  // Monkey-patch the overloaded `create` method. The SDK's overload
  // union makes a plain function assignment incompatible, so we pin the
  // patched function to the inherited method's exact type — narrowing,
  // not widening, and no `any` involved.
  client.chat.completions.create = ((
    params: OpenAI.Chat.Completions.ChatCompletionCreateParams,
    options?: OpenAI.RequestOptions,
  ) => mockCreate(params, options)) as typeof client.chat.completions.create
  return client
}

/**
 * Concrete test subclass. The base now calls the OpenAI SDK directly, so the
 * subclass just supplies a stub client whose `chat.completions.create` routes
 * into `mockCreate` for per-test setup. Constructor signature mirrors the
 * pre-refactor `(config, model, name)` shape so existing call sites read
 * naturally; `config` is ignored.
 */
class TestChatCompletionsAdapter extends OpenAIBaseChatCompletionsTextAdapter<string> {
  constructor(_config: unknown, model: string, name = 'openai-base') {
    super(model, name, makeStubClient())
  }
}

// Helper to create async iterable from chunks
function createAsyncIterable<T>(chunks: Array<T>): AsyncIterable<T> {
  return {
    [Symbol.asyncIterator]() {
      let index = 0
      return {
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
  mockCreate = vi.fn().mockImplementation((params) => {
    if (params.stream) {
      return Promise.resolve(createAsyncIterable(streamChunks))
    }
    return Promise.resolve(nonStreamResponse)
  })
}

const testConfig = {
  apiKey: 'test-api-key',
  baseURL: 'https://api.test-provider.com/v1',
}

const weatherTool: Tool = {
  name: 'lookup_weather',
  description: 'Return the forecast for a location',
}

describe('strict fallback warning (#1213)', () => {
  it('warns once per tool when its schema cannot be sent as strict', async () => {
    setupMockSdkClient([])
    const warn = vi.fn()
    const logger = resolveDebugOption({
      logger: { debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() },
    })
    const refTool: Tool = {
      name: 'lookup_user',
      description: 'Find a user',
      inputSchema: {
        type: 'object',
        properties: { user: { $ref: '#/$defs/user' } },
        required: ['user'],
      },
    }
    const adapter = new TestChatCompletionsAdapter(testConfig, 'test-model')

    for (let i = 0; i < 2; i++) {
      for await (const _ of adapter.chatStream({
        threadId: 'thread-1',
        logger,
        model: 'test-model',
        messages: [{ role: 'user', content: 'hi' }],
        tools: [refTool, weatherTool],
      })) {
        // drain
      }
    }

    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]![0]).toContain('"lookup_user"')
    expect(warn.mock.calls[0]![0]).toContain('$ref')
  })

  it.each([
    ['strictFallbackWarning is false', false, 'development'],
    ['NODE_ENV is production', true, 'production'],
  ])('does not warn when %s', async (_label, flag, nodeEnv) => {
    vi.stubEnv('NODE_ENV', nodeEnv)
    setupMockSdkClient([])
    const warn = vi.fn()
    const logger = resolveDebugOption({
      logger: { debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() },
    })
    const refTool: Tool = {
      name: 'lookup_user',
      description: 'Find a user',
      inputSchema: {
        type: 'object',
        properties: { user: { $ref: '#/$defs/user' } },
        required: ['user'],
      },
    }
    class Adapter extends OpenAIBaseChatCompletionsTextAdapter<string> {
      constructor() {
        super('test-model', 'openai-base', makeStubClient(), {
          strictFallbackWarning: flag,
        })
      }
    }

    for await (const _ of new Adapter().chatStream({
      threadId: 'thread-1',
      logger,
      model: 'test-model',
      messages: [{ role: 'user', content: 'hi' }],
      tools: [refTool],
    })) {
      // drain
    }

    expect(warn).not.toHaveBeenCalled()
    vi.unstubAllEnvs()
  })
})

describe('OpenAIBaseChatCompletionsTextAdapter', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  describe('instantiation', () => {
    it('creates an adapter with default name', () => {
      const adapter = new TestChatCompletionsAdapter(testConfig, 'test-model')

      expect(adapter).toBeDefined()
      expect(adapter.kind).toBe('text')
      expect(adapter.name).toBe('openai-base')
      expect(adapter.model).toBe('test-model')
    })

    it('creates an adapter with custom name', () => {
      const adapter = new TestChatCompletionsAdapter(
        testConfig,
        'test-model',
        'my-provider',
      )

      expect(adapter).toBeDefined()
      expect(adapter.name).toBe('my-provider')
    })

    it('creates an adapter with custom baseURL', () => {
      const adapter = new TestChatCompletionsAdapter(
        {
          apiKey: 'test-key',
          baseURL: 'https://custom.api.example.com/v1',
        },
        'custom-model',
      )

      expect(adapter).toBeDefined()
      expect(adapter.model).toBe('custom-model')
    })
  })

  describe('streaming event sequence', () => {
    it('emits RUN_STARTED as the first event', async () => {
      const streamChunks = [
        {
          id: 'chatcmpl-123',
          model: 'test-model',
          choices: [
            {
              delta: { content: 'Hello' },
              finish_reason: null,
            },
          ],
        },
        {
          id: 'chatcmpl-123',
          model: 'test-model',
          choices: [
            {
              delta: {},
              finish_reason: 'stop',
            },
          ],
          usage: {
            prompt_tokens: 5,
            completion_tokens: 1,
            total_tokens: 6,
          },
        },
      ]

      setupMockSdkClient(streamChunks)
      const adapter = new TestChatCompletionsAdapter(testConfig, 'test-model')
      const chunks: Array<AdapterYieldChunk> = []

      for await (const chunk of adapter.chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'test-model',
        messages: [{ role: 'user', content: 'Hello' }],
      })) {
        chunks.push(chunk)
      }

      expect(chunks[0]?.type).toBe('RUN_STARTED')
      if (chunks[0]?.type === 'RUN_STARTED') {
        expect(chunks[0].runId).toBeDefined()
        expect(chunks[0].model).toBe('test-model')
      }
    })

    it('emits TEXT_MESSAGE_START before TEXT_MESSAGE_CONTENT', async () => {
      const streamChunks = [
        {
          id: 'chatcmpl-123',
          model: 'test-model',
          choices: [
            {
              delta: { content: 'Hello' },
              finish_reason: null,
            },
          ],
        },
        {
          id: 'chatcmpl-123',
          model: 'test-model',
          choices: [
            {
              delta: {},
              finish_reason: 'stop',
            },
          ],
          usage: {
            prompt_tokens: 5,
            completion_tokens: 1,
            total_tokens: 6,
          },
        },
      ]

      setupMockSdkClient(streamChunks)
      const adapter = new TestChatCompletionsAdapter(testConfig, 'test-model')
      const chunks: Array<AdapterYieldChunk> = []

      for await (const chunk of adapter.chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'test-model',
        messages: [{ role: 'user', content: 'Hello' }],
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

    it('emits proper AG-UI event sequence: RUN_STARTED -> TEXT_MESSAGE_START -> TEXT_MESSAGE_CONTENT -> TEXT_MESSAGE_END -> RUN_FINISHED', async () => {
      const streamChunks = [
        {
          id: 'chatcmpl-123',
          model: 'test-model',
          choices: [
            {
              delta: { content: 'Hello world' },
              finish_reason: null,
            },
          ],
        },
        {
          id: 'chatcmpl-123',
          model: 'test-model',
          choices: [
            {
              delta: {},
              finish_reason: 'stop',
            },
          ],
          usage: {
            prompt_tokens: 5,
            completion_tokens: 2,
            total_tokens: 7,
          },
        },
      ]

      setupMockSdkClient(streamChunks)
      const adapter = new TestChatCompletionsAdapter(testConfig, 'test-model')
      const chunks: Array<AdapterYieldChunk> = []

      for await (const chunk of adapter.chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'test-model',
        messages: [{ role: 'user', content: 'Hello' }],
      })) {
        chunks.push(chunk)
      }

      // Verify proper AG-UI event sequence
      const eventTypes = chunks.map((c) => c.type)

      // Should start with RUN_STARTED
      expect(eventTypes[0]).toBe('RUN_STARTED')

      // Should have TEXT_MESSAGE_START before TEXT_MESSAGE_CONTENT
      const textStartIndex = eventTypes.indexOf(EventType.TEXT_MESSAGE_START)
      const textContentIndex = eventTypes.indexOf(
        EventType.TEXT_MESSAGE_CONTENT,
      )
      expect(textStartIndex).toBeGreaterThan(-1)
      expect(textContentIndex).toBeGreaterThan(textStartIndex)

      // Should have TEXT_MESSAGE_END before RUN_FINISHED
      const textEndIndex = eventTypes.indexOf(EventType.TEXT_MESSAGE_END)
      const runFinishedIndex = eventTypes.indexOf(EventType.RUN_FINISHED)
      expect(textEndIndex).toBeGreaterThan(-1)
      expect(runFinishedIndex).toBeGreaterThan(textEndIndex)

      // Verify RUN_FINISHED has proper data
      const runFinishedChunk = chunks.find((c) => c.type === 'RUN_FINISHED')
      if (runFinishedChunk?.type === 'RUN_FINISHED') {
        expect(runFinishedChunk.finishReason).toBe('stop')
        expect(runFinishedChunk.usage).toBeDefined()
      }
    })

    it('emits TEXT_MESSAGE_END and RUN_FINISHED at the end with usage data', async () => {
      const streamChunks = [
        {
          id: 'chatcmpl-123',
          model: 'test-model',
          choices: [
            {
              delta: { content: 'Hello' },
              finish_reason: null,
            },
          ],
        },
        {
          id: 'chatcmpl-123',
          model: 'test-model',
          choices: [
            {
              delta: {},
              finish_reason: 'stop',
            },
          ],
          usage: {
            prompt_tokens: 5,
            completion_tokens: 1,
            total_tokens: 6,
          },
        },
      ]

      setupMockSdkClient(streamChunks)
      const adapter = new TestChatCompletionsAdapter(testConfig, 'test-model')
      const chunks: Array<AdapterYieldChunk> = []

      for await (const chunk of adapter.chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'test-model',
        messages: [{ role: 'user', content: 'Hello' }],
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

    it('streams content with correct accumulated values', async () => {
      const streamChunks = [
        {
          id: 'chatcmpl-stream',
          model: 'test-model',
          choices: [
            {
              delta: { content: 'Hello ' },
              finish_reason: null,
            },
          ],
        },
        {
          id: 'chatcmpl-stream',
          model: 'test-model',
          choices: [
            {
              delta: { content: 'world' },
              finish_reason: null,
            },
          ],
        },
        {
          id: 'chatcmpl-stream',
          model: 'test-model',
          choices: [
            {
              delta: {},
              finish_reason: 'stop',
            },
          ],
          usage: {
            prompt_tokens: 5,
            completion_tokens: 2,
            total_tokens: 7,
          },
        },
      ]

      setupMockSdkClient(streamChunks)
      const adapter = new TestChatCompletionsAdapter(testConfig, 'test-model')
      const chunks: Array<AdapterYieldChunk> = []

      for await (const chunk of adapter.chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'test-model',
        messages: [{ role: 'user', content: 'Say hello' }],
      })) {
        chunks.push(chunk)
      }

      // Check TEXT_MESSAGE_CONTENT events have correct accumulated content
      const contentChunks = chunks.filter(
        (c) => c.type === 'TEXT_MESSAGE_CONTENT',
      )
      expect(contentChunks.length).toBe(2)

      const firstContent = contentChunks[0]
      if (firstContent?.type === 'TEXT_MESSAGE_CONTENT') {
        expect(firstContent.delta).toBe('Hello ')
        expect(firstContent.content).toBe('Hello ')
      }

      const secondContent = contentChunks[1]
      if (secondContent?.type === 'TEXT_MESSAGE_CONTENT') {
        expect(secondContent.delta).toBe('world')
        expect(secondContent.content).toBe('Hello world')
      }
    })
  })

  describe('tool call events', () => {
    it('undoes strict null-widening before emitting the completed tool input', async () => {
      const strictTool: Tool = {
        name: 'ask_user',
        description: 'Ask a question',
        inputSchema: {
          type: 'object',
          properties: {
            question: { type: 'string' },
            options: { type: 'array', items: { type: 'string' } },
            nullableNote: { type: ['string', 'null'] },
          },
          required: ['question', 'nullableNote'],
        },
      }
      setupMockSdkClient([
        {
          id: 'chatcmpl-null-input',
          model: 'test-model',
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call-null-input',
                    type: 'function',
                    function: {
                      name: 'ask_user',
                      arguments:
                        '{"question":"Which one?","options":null,"nullableNote":null}',
                    },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        },
        {
          id: 'chatcmpl-null-input',
          model: 'test-model',
          choices: [{ delta: {}, finish_reason: 'tool_calls' }],
        },
      ])
      const adapter = new TestChatCompletionsAdapter(testConfig, 'test-model')
      const chunks: Array<AdapterYieldChunk> = []

      for await (const chunk of adapter.chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'test-model',
        messages: [{ role: 'user', content: 'Ask me' }],
        tools: [strictTool],
      })) {
        chunks.push(chunk)
      }

      const toolCallEnd = chunks.find((chunk) => chunk.type === 'TOOL_CALL_END')
      if (toolCallEnd?.type !== 'TOOL_CALL_END') {
        throw new Error('expected TOOL_CALL_END')
      }
      expect(toolCallEnd.input).toEqual({
        question: 'Which one?',
        nullableNote: null,
      })
    })

    it('emits TOOL_CALL_START -> TOOL_CALL_ARGS -> TOOL_CALL_END', async () => {
      const streamChunks = [
        {
          id: 'chatcmpl-456',
          model: 'test-model',
          choices: [
            {
              delta: {
                tool_calls: [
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
              finish_reason: null,
            },
          ],
        },
        {
          id: 'chatcmpl-456',
          model: 'test-model',
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    function: {
                      arguments: '"Berlin"}',
                    },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        },
        {
          id: 'chatcmpl-456',
          model: 'test-model',
          choices: [
            {
              delta: {},
              finish_reason: 'tool_calls',
            },
          ],
          usage: {
            prompt_tokens: 10,
            completion_tokens: 5,
            total_tokens: 15,
          },
        },
      ]

      setupMockSdkClient(streamChunks)
      const adapter = new TestChatCompletionsAdapter(testConfig, 'test-model')
      const chunks: Array<AdapterYieldChunk> = []

      for await (const chunk of adapter.chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'test-model',
        messages: [{ role: 'user', content: 'Weather in Berlin?' }],
        tools: [weatherTool],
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

    it('emits parentMessageId on tool-first tool calls matching the assistant message id', async () => {
      // Tool call streams before any text content. parentMessageId must bind the
      // tool call to the same assistant message id the eventual TEXT_MESSAGE_START
      // uses so the message id stays stable mid-stream (#477).
      const streamChunks = [
        {
          id: 'chatcmpl-tf',
          model: 'test-model',
          choices: [
            {
              delta: {
                tool_calls: [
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
              finish_reason: null,
            },
          ],
        },
        {
          id: 'chatcmpl-tf',
          model: 'test-model',
          choices: [
            { delta: { content: 'It is sunny.' }, finish_reason: null },
          ],
        },
        {
          id: 'chatcmpl-tf',
          model: 'test-model',
          choices: [{ delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 7, total_tokens: 17 },
        },
      ]

      setupMockSdkClient(streamChunks)
      const adapter = new TestChatCompletionsAdapter(testConfig, 'test-model')
      const chunks: Array<AdapterYieldChunk> = []

      for await (const chunk of adapter.chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'test-model',
        messages: [{ role: 'user', content: 'Weather in Berlin?' }],
        tools: [weatherTool],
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
  })

  describe('error handling', () => {
    it('points document parts at the Responses adapter', async () => {
      mockCreate = vi.fn()
      const adapter = new TestChatCompletionsAdapter(testConfig, 'test-model')
      const chunks: Array<AdapterYieldChunk> = []

      for await (const chunk of adapter.chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'test-model',
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', content: 'summarize this' },
              {
                type: 'document',
                source: {
                  type: 'data',
                  value: 'JVBERi0xLjQK',
                  mimeType: 'application/pdf',
                },
              },
            ],
          },
        ],
      })) {
        chunks.push(chunk)
      }

      const runErrorChunk = chunks.find((c) => c.type === 'RUN_ERROR')
      expect(runErrorChunk).toBeDefined()
      if (runErrorChunk?.type === 'RUN_ERROR') {
        expect(runErrorChunk.message).toMatch(/Responses adapter/)
        expect(runErrorChunk.message).toMatch(/document/)
      }
      // No request should have been attempted.
      expect(mockCreate).not.toHaveBeenCalled()
    })

    it('emits RUN_ERROR on stream error', async () => {
      const streamChunks = [
        {
          id: 'chatcmpl-123',
          model: 'test-model',
          choices: [
            {
              delta: { content: 'Hello' },
              finish_reason: null,
            },
          ],
        },
      ]

      // Create an async iterable that throws mid-stream
      const errorIterable = {
        [Symbol.asyncIterator]() {
          let index = 0
          return {
            async next() {
              if (index < streamChunks.length) {
                return { value: streamChunks[index++]!, done: false }
              }
              throw new Error('Stream interrupted')
            },
          }
        },
      }

      mockCreate = vi.fn().mockResolvedValue(errorIterable)

      const adapter = new TestChatCompletionsAdapter(testConfig, 'test-model')
      const chunks: Array<AdapterYieldChunk> = []
      const errorsSpy = vi.spyOn(testLogger, 'errors')

      try {
        for await (const chunk of adapter.chatStream({
          threadId: 'thread-1',
          logger: testLogger,
          model: 'test-model',
          messages: [{ role: 'user', content: 'Hello' }],
        })) {
          chunks.push(chunk)
          if (chunk.type === EventType.RUN_ERROR) break
        }

        // Should emit RUN_ERROR
        const runErrorChunk = chunks.find((c) => c.type === 'RUN_ERROR')
        expect(runErrorChunk).toBeDefined()
        if (runErrorChunk?.type === 'RUN_ERROR') {
          expect(runErrorChunk.error!.message).toBe('Stream interrupted')
        }
        expect(errorsSpy).toHaveBeenCalledWith(
          'openai-base.processStreamChunks fatal',
          expect.objectContaining({
            source: 'openai-base.processStreamChunks',
          }),
        )
      } finally {
        errorsSpy.mockRestore()
      }
    })

    it('keeps received usage on the RUN_ERROR when the stream throws', async () => {
      const streamChunks = [
        {
          id: 'chatcmpl-123',
          model: 'test-model',
          choices: [{ delta: { content: 'Hello' }, finish_reason: null }],
          usage: { prompt_tokens: 7, completion_tokens: 1, total_tokens: 8 },
        },
      ]
      mockCreate = vi.fn().mockResolvedValue({
        [Symbol.asyncIterator]() {
          let index = 0
          return {
            async next() {
              if (index < streamChunks.length) {
                return { value: streamChunks[index++]!, done: false }
              }
              throw new Error('Stream interrupted')
            },
          }
        },
      })

      const adapter = new TestChatCompletionsAdapter(testConfig, 'test-model')
      const chunks: Array<AdapterYieldChunk> = []
      for await (const chunk of adapter.chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'test-model',
        messages: [{ role: 'user', content: 'Hello' }],
      })) {
        chunks.push(chunk)
      }

      expect(chunks.at(-1)).toMatchObject({
        type: 'RUN_ERROR',
        message: 'Stream interrupted',
        usage: { promptTokens: 7, completionTokens: 1, totalTokens: 8 },
      })
    })

    it('emits RUN_STARTED then RUN_ERROR when client.create throws', async () => {
      mockCreate = vi.fn().mockRejectedValue(new Error('API key invalid'))

      const adapter = new TestChatCompletionsAdapter(testConfig, 'test-model')
      const chunks: Array<AdapterYieldChunk> = []

      for await (const chunk of adapter.chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'test-model',
        messages: [{ role: 'user', content: 'Hello' }],
      })) {
        chunks.push(chunk)
      }

      // Should have RUN_STARTED followed by RUN_ERROR
      expect(chunks.length).toBe(2)
      expect(chunks[0]?.type).toBe('RUN_STARTED')
      expect(chunks[1]?.type).toBe('RUN_ERROR')
      if (chunks[1]?.type === 'RUN_ERROR') {
        expect(chunks[1].error!.message).toBe('API key invalid')
      }
    })

    it("forwards the SDK error's `.error` body as RUN_ERROR.rawEvent", async () => {
      const providerBody = {
        type: 'insufficient_quota',
        message: 'You exceeded your current quota',
        code: 'insufficient_quota',
      }
      mockCreate = vi.fn().mockRejectedValue(
        Object.assign(new Error('429 You exceeded your current quota'), {
          status: 429,
          error: providerBody,
        }),
      )

      const adapter = new TestChatCompletionsAdapter(testConfig, 'test-model')
      const chunks: Array<AdapterYieldChunk> = []
      for await (const chunk of adapter.chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'test-model',
        messages: [{ role: 'user', content: 'Hello' }],
      })) {
        chunks.push(chunk)
      }

      const runError = chunks.find((c) => c.type === 'RUN_ERROR')
      expect(runError).toBeDefined()
      if (runError?.type === 'RUN_ERROR') {
        expect(runError.rawEvent).toEqual(providerBody)
      }
    })

    it('omits rawEvent when the error carries no provider body', async () => {
      mockCreate = vi.fn().mockRejectedValue(new Error('network down'))

      const adapter = new TestChatCompletionsAdapter(testConfig, 'test-model')
      const chunks: Array<AdapterYieldChunk> = []
      for await (const chunk of adapter.chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'test-model',
        messages: [{ role: 'user', content: 'Hello' }],
      })) {
        chunks.push(chunk)
      }

      const runError = chunks.find((c) => c.type === 'RUN_ERROR')
      expect(runError).toBeDefined()
      if (runError?.type === 'RUN_ERROR') {
        expect(runError).not.toHaveProperty('rawEvent')
      }
    })
  })

  describe('structured output', () => {
    it('generates structured output and parses JSON response', async () => {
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

      const adapter = new TestChatCompletionsAdapter(testConfig, 'test-model')

      const result = await adapter.structuredOutput({
        chatOptions: {
          threadId: 'thread-1',
          logger: testLogger,
          model: 'test-model',
          messages: [{ role: 'user', content: 'Give me a person object' }],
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
      expect(result.rawText).toBe('{"name":"Alice","age":30}')

      // Verify stream: false was passed (second arg is request options)
      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          stream: false,
          response_format: expect.objectContaining({
            type: 'json_schema',
          }),
        }),
        expect.anything(),
      )
    })

    it('forwards response.usage on structuredOutput', async () => {
      setupMockSdkClient([], {
        choices: [
          {
            message: {
              content: '{"name":"Alice","age":30}',
            },
          },
        ],
        usage: {
          prompt_tokens: 11,
          completion_tokens: 5,
          total_tokens: 16,
        },
      })

      const adapter = new TestChatCompletionsAdapter(testConfig, 'test-model')

      const result = await adapter.structuredOutput({
        chatOptions: {
          threadId: 'thread-1',
          logger: testLogger,
          model: 'test-model',
          messages: [{ role: 'user', content: 'Give me a person object' }],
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

      expect(result.usage).toEqual({
        promptTokens: 11,
        completionTokens: 5,
        totalTokens: 16,
      })
    })

    it('passes provider nulls through unchanged (engine un-widens, not the adapter)', async () => {
      const nonStreamResponse = {
        choices: [
          {
            message: {
              content: '{"name":"Alice","nickname":null}',
            },
          },
        ],
      }

      setupMockSdkClient([], nonStreamResponse)

      const adapter = new TestChatCompletionsAdapter(testConfig, 'test-model')

      const result = await adapter.structuredOutput({
        chatOptions: {
          threadId: 'thread-1',
          logger: testLogger,
          model: 'test-model',
          messages: [{ role: 'user', content: 'Give me a person object' }],
        },
        outputSchema: {
          type: 'object',
          properties: {
            name: { type: 'string' },
            nickname: { type: 'string' },
          },
          required: ['name'],
        },
      })

      // `result.data` is typed as `unknown` from the schema-less call;
      // narrow it to the shape this test produces.
      const data = result.data as { name?: string; nickname?: string | null }
      // The adapter no longer strips nulls — strict-mode null-widening is undone
      // precisely by the engine, which holds the schema's widening map. A blind
      // adapter-level strip would also destroy genuine `.nullable()` nulls, so
      // the adapter passes the provider's payload through verbatim.
      expect(data.name).toBe('Alice')
      expect(data.nickname).toBeNull()
    })

    it('throws on invalid JSON response', async () => {
      const nonStreamResponse = {
        choices: [
          {
            message: {
              content: 'not valid json',
            },
          },
        ],
      }

      setupMockSdkClient([], nonStreamResponse)

      const adapter = new TestChatCompletionsAdapter(testConfig, 'test-model')

      await expect(
        adapter.structuredOutput({
          chatOptions: {
            threadId: 'thread-1',
            logger: testLogger,
            model: 'test-model',
            messages: [{ role: 'user', content: 'Give me a person object' }],
          },
          outputSchema: {
            type: 'object',
            properties: {
              name: { type: 'string' },
            },
            required: ['name'],
          },
        }),
      ).rejects.toThrow('Failed to parse structured output as JSON')
    })

    it('reports a finish_reason=length response as truncation, not a parse error (#1426)', async () => {
      const nonStreamResponse = {
        choices: [
          {
            message: { content: '{"name":"Ada' },
            finish_reason: 'length',
          },
        ],
      }
      setupMockSdkClient([], nonStreamResponse)

      const adapter = new TestChatCompletionsAdapter(testConfig, 'test-model')

      await expect(
        adapter.structuredOutput({
          chatOptions: {
            threadId: 'thread-1',
            logger: testLogger,
            model: 'test-model',
            messages: [{ role: 'user', content: 'Give me a person object' }],
          },
          outputSchema: {
            type: 'object',
            properties: { name: { type: 'string' } },
            required: ['name'],
          },
        }),
      ).rejects.toThrow(/cut off because the maximum token limit was reached/)
    })

    it('reports finish_reason=length as truncation even when content is empty (reasoning budget exhausted)', async () => {
      const nonStreamResponse = {
        choices: [{ message: { content: null }, finish_reason: 'length' }],
      }
      setupMockSdkClient([], nonStreamResponse)

      const adapter = new TestChatCompletionsAdapter(testConfig, 'test-model')

      await expect(
        adapter.structuredOutput({
          chatOptions: {
            threadId: 'thread-1',
            logger: testLogger,
            model: 'test-model',
            messages: [{ role: 'user', content: 'Give me a person object' }],
          },
          outputSchema: {
            type: 'object',
            properties: { name: { type: 'string' } },
            required: ['name'],
          },
        }),
      ).rejects.toThrow(/cut off because the maximum token limit was reached/)
    })

    it('throws a clear "no content" error when content is empty', async () => {
      const nonStreamResponse = {
        choices: [{ message: { content: '' } }],
      }
      setupMockSdkClient([], nonStreamResponse)

      const adapter = new TestChatCompletionsAdapter(testConfig, 'test-model')

      // Empty content must surface as a distinct error rather than masquerade
      // as a JSON-parse failure on an empty string.
      await expect(
        adapter.structuredOutput({
          chatOptions: {
            threadId: 'thread-1',
            logger: testLogger,
            model: 'test-model',
            messages: [{ role: 'user', content: 'Give me data' }],
          },
          outputSchema: { type: 'object' },
        }),
      ).rejects.toThrow('response contained no content')
    })

    it('throws the refusal when the model refuses', async () => {
      setupMockSdkClient([], {
        choices: [
          {
            message: { content: null, refusal: "I can't help with that." },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 5, completion_tokens: 4, total_tokens: 9 },
      })
      const adapter = new TestChatCompletionsAdapter(testConfig, 'test-model')

      await expect(
        adapter.structuredOutput({
          chatOptions: {
            threadId: 'thread-1',
            logger: testLogger,
            model: 'test-model',
            messages: [{ role: 'user', content: 'Give me data' }],
          },
          outputSchema: { type: 'object' },
        }),
      ).rejects.toMatchObject({
        message: "Model refused to respond: I can't help with that.",
        code: 'refusal',
        usage: { promptTokens: 5, completionTokens: 4, totalTokens: 9 },
      })
    })

    it('throws a clear "no content" error when content is missing', async () => {
      const nonStreamResponse = {
        choices: [{ message: {} }],
      }
      setupMockSdkClient([], nonStreamResponse)

      const adapter = new TestChatCompletionsAdapter(testConfig, 'test-model')

      await expect(
        adapter.structuredOutput({
          chatOptions: {
            threadId: 'thread-1',
            logger: testLogger,
            model: 'test-model',
            messages: [{ role: 'user', content: 'Give me data' }],
          },
          outputSchema: { type: 'object' },
        }),
      ).rejects.toThrow('response contained no content')
    })
    it.each([
      ['truncation', { content: '{"name":"Ada' }, 'length'],
      ['no content', { content: '' }, 'stop'],
      ['parse failure', { content: 'not valid json' }, 'stop'],
    ])(
      'attaches the response usage to the thrown error (%s)',
      async (_label, message, finishReason) => {
        setupMockSdkClient([], {
          choices: [{ message, finish_reason: finishReason }],
          usage: { prompt_tokens: 5, completion_tokens: 4, total_tokens: 9 },
        })
        const adapter = new TestChatCompletionsAdapter(testConfig, 'test-model')

        await expect(
          adapter.structuredOutput({
            chatOptions: {
              threadId: 'thread-1',
              logger: testLogger,
              model: 'test-model',
              messages: [{ role: 'user', content: 'Give me data' }],
            },
            outputSchema: { type: 'object' },
          }),
        ).rejects.toMatchObject({
          usage: { promptTokens: 5, completionTokens: 4, totalTokens: 9 },
        })
      },
    )
  })

  describe('malformed tool arguments', () => {
    it.each([true, false])(
      'preserves malformed arguments for tool-error handling (finish_reason=%s)',
      async (withFinishReason) => {
        const streamChunks = [
          {
            id: 'chatcmpl-drain',
            model: 'test-model',
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_drain',
                      type: 'function',
                      function: {
                        name: 'lookup_weather',
                        arguments: '{"location":', // truncated — invalid JSON
                      },
                    },
                  ],
                },
                finish_reason: withFinishReason ? 'tool_calls' : null,
              },
            ],
          },
        ]

        setupMockSdkClient(streamChunks)
        const errorsSpy = vi.spyOn(testLogger, 'errors')
        const adapter = new TestChatCompletionsAdapter(testConfig, 'test-model')
        const chunks: Array<AdapterYieldChunk> = []

        try {
          for await (const chunk of adapter.chatStream({
            threadId: 'thread-1',
            logger: testLogger,
            model: 'test-model',
            messages: [{ role: 'user', content: 'Weather?' }],
            tools: [weatherTool],
          })) {
            chunks.push(chunk)
          }

          const toolEnd = chunks.find((chunk) => chunk.type === 'TOOL_CALL_END')
          expect(toolEnd).toBeDefined()
          expect(toolEnd).toMatchObject({ args: '{"location":' })
          expect(toolEnd).not.toHaveProperty('input')
          expect(
            chunks.find((chunk) => chunk.type === 'TOOL_CALL_ARGS'),
          ).toMatchObject({
            toolCallId: 'call_drain',
            delta: '{"location":',
          })

          const parseError = errorsSpy.mock.calls.find((c) =>
            String(c[0]).includes('tool-args JSON parse failed'),
          )
          expect(parseError).toBeDefined()
          const ctx = parseError![1] as Record<string, unknown>
          expect(ctx['toolCallId']).toBe('call_drain')
          expect(ctx['toolName']).toBe('lookup_weather')
          expect(ctx['rawArguments']).toBe('{"location":')
        } finally {
          errorsSpy.mockRestore()
        }
      },
    )
  })

  describe('raw tool arguments', () => {
    it.each([true, false])(
      'sends the accumulated argument string as args on TOOL_CALL_END (finish_reason=%s)',
      async (withFinishReason) => {
        setupMockSdkClient([
          {
            id: 'chatcmpl-raw',
            model: 'test-model',
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_raw',
                      type: 'function',
                      function: { name: 'lookup_weather', arguments: '{"n": ' },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          },
          {
            id: 'chatcmpl-raw',
            model: 'test-model',
            choices: [
              {
                delta: {
                  tool_calls: [{ index: 0, function: { arguments: '1.50}' } }],
                },
                finish_reason: withFinishReason ? 'tool_calls' : null,
              },
            ],
          },
        ])
        const adapter = new TestChatCompletionsAdapter(testConfig, 'test-model')
        const chunks: Array<AdapterYieldChunk> = []
        for await (const chunk of adapter.chatStream({
          threadId: 'thread-1',
          logger: testLogger,
          model: 'test-model',
          messages: [{ role: 'user', content: 'Weather?' }],
          tools: [weatherTool],
        })) {
          chunks.push(chunk)
        }

        const toolEnd = chunks.find((chunk) => chunk.type === 'TOOL_CALL_END')
        expect(toolEnd).toMatchObject({
          toolCallId: 'call_raw',
          args: '{"n": 1.50}',
          input: { n: 1.5 },
        })
      },
    )
  })

  describe('subclassing', () => {
    it('allows subclassing with custom name', () => {
      class MyProviderAdapter extends OpenAIBaseChatCompletionsTextAdapter<string> {
        constructor(_apiKey: string, model: string) {
          super(model, 'my-provider', makeStubClient())
        }
      }

      const adapter = new MyProviderAdapter('test-key', 'my-model')
      expect(adapter.name).toBe('my-provider')
      expect(adapter.kind).toBe('text')
      expect(adapter.model).toBe('my-model')
    })
  })

  describe('request forwarding', () => {
    it('forwards modelOptions to the API request', async () => {
      const streamChunks = [
        {
          id: 'chatcmpl-123',
          model: 'test-model',
          choices: [{ delta: { content: 'Hi' }, finish_reason: null }],
        },
        {
          id: 'chatcmpl-123',
          model: 'test-model',
          choices: [{ delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 },
        },
      ]

      setupMockSdkClient(streamChunks)
      const adapter = new TestChatCompletionsAdapter(testConfig, 'test-model')

      const chunks: Array<AdapterYieldChunk> = []
      for await (const chunk of adapter.chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'test-model',
        messages: [{ role: 'user', content: 'Hello' }],
        modelOptions: { frequency_penalty: 0.5, presence_penalty: 0.3 },
      })) {
        chunks.push(chunk)
      }

      // Verify modelOptions were forwarded
      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          frequency_penalty: 0.5,
          presence_penalty: 0.3,
        }),
        expect.anything(),
      )
    })

    it('includes stream_options only for streaming calls', async () => {
      const streamChunks = [
        {
          id: 'chatcmpl-123',
          model: 'test-model',
          choices: [{ delta: { content: 'Hi' }, finish_reason: null }],
        },
        {
          id: 'chatcmpl-123',
          model: 'test-model',
          choices: [{ delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 },
        },
      ]

      setupMockSdkClient(streamChunks)
      const adapter = new TestChatCompletionsAdapter(testConfig, 'test-model')

      const chunks: Array<AdapterYieldChunk> = []
      for await (const chunk of adapter.chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'test-model',
        messages: [{ role: 'user', content: 'Hello' }],
      })) {
        chunks.push(chunk)
      }

      // Streaming call should include stream_options
      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          stream: true,
          stream_options: { include_usage: true },
        }),
        expect.anything(),
      )
    })

    it('does not include stream_options in structured output calls', async () => {
      const nonStreamResponse = {
        choices: [{ message: { content: '{"name":"Alice"}' } }],
      }

      setupMockSdkClient([], nonStreamResponse)

      const adapter = new TestChatCompletionsAdapter(testConfig, 'test-model')

      await adapter.structuredOutput({
        chatOptions: {
          threadId: 'thread-1',
          logger: testLogger,
          model: 'test-model',
          messages: [{ role: 'user', content: 'Give me a person' }],
        },
        outputSchema: {
          type: 'object',
          properties: { name: { type: 'string' } },
          required: ['name'],
        },
      })

      // Structured output call should NOT have stream_options
      const callArgs = mockCreate.mock.calls[0]![0]
      expect(callArgs.stream).toBe(false)
      expect(callArgs.stream_options).toBeUndefined()
    })

    it('wires outputSchema into response_format alongside tools for native combined mode (#605)', async () => {
      const streamChunks = [
        {
          id: 'chatcmpl-1',
          model: 'test-model',
          choices: [
            { delta: { content: '{"city":"NYC"}' }, finish_reason: null },
          ],
        },
        {
          id: 'chatcmpl-1',
          model: 'test-model',
          choices: [{ delta: {}, finish_reason: 'stop' }],
        },
      ]

      setupMockSdkClient(streamChunks)
      const adapter = new TestChatCompletionsAdapter(testConfig, 'test-model')
      // Sanity-check the capability advertisement.
      expect(adapter.supportsCombinedToolsAndSchema()).toBe(true)

      for await (const _ of adapter.chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'test-model',
        messages: [{ role: 'user', content: 'Hello' }],
        tools: [weatherTool],
        outputSchema: {
          type: 'object',
          properties: { city: { type: 'string' } },
          required: ['city'],
        },
      })) {
        // drain
      }

      expect(mockCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          stream: true,
          tools: expect.any(Array),
          response_format: expect.objectContaining({
            type: 'json_schema',
            json_schema: expect.objectContaining({
              name: 'structured_output',
              strict: true,
              schema: expect.objectContaining({ type: 'object' }),
            }),
          }),
        }),
        expect.anything(),
      )
    })

    it('is not combined in JSON mode, and keeps the caller json_object without a schema prompt', async () => {
      const streamChunks = [
        {
          id: 'chatcmpl-1',
          model: 'test-model',
          choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }],
        },
      ]

      setupMockSdkClient(streamChunks)
      const adapter = new TestChatCompletionsAdapter(testConfig, 'test-model')
      const modelOptions = { response_format: { type: 'json_object' } }
      expect(adapter.supportsCombinedToolsAndSchema(modelOptions)).toBe(false)

      for await (const _ of adapter.chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'test-model',
        messages: [{ role: 'user', content: 'Hello' }],
        tools: [weatherTool],
        modelOptions,
        outputSchema: {
          type: 'object',
          properties: { city: { type: 'string' } },
          required: ['city'],
        },
      })) {
        // drain
      }

      const request = mockCreate.mock.calls[0]![0] as {
        response_format?: unknown
        messages: Array<{ role: string }>
      }
      expect(request.response_format).toEqual({ type: 'json_object' })
      expect(request.messages.some((m) => m.role === 'system')).toBe(false)
    })

    it('omits response_format when outputSchema is not set', async () => {
      const streamChunks = [
        {
          id: 'chatcmpl-1',
          model: 'test-model',
          choices: [{ delta: { content: 'Hi' }, finish_reason: null }],
        },
        {
          id: 'chatcmpl-1',
          model: 'test-model',
          choices: [{ delta: {}, finish_reason: 'stop' }],
        },
      ]

      setupMockSdkClient(streamChunks)
      const adapter = new TestChatCompletionsAdapter(testConfig, 'test-model')

      for await (const _ of adapter.chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'test-model',
        messages: [{ role: 'user', content: 'Hello' }],
      })) {
        // drain
      }

      const callArgs = mockCreate.mock.calls[0]![0] as unknown as Record<
        string,
        unknown
      >
      expect(callArgs.response_format).toBeUndefined()
    })

    it('forwards request headers and signal to SDK create calls', async () => {
      const streamChunks = [
        {
          id: 'chatcmpl-123',
          model: 'test-model',
          choices: [{ delta: { content: 'Hi' }, finish_reason: null }],
        },
        {
          id: 'chatcmpl-123',
          model: 'test-model',
          choices: [{ delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 },
        },
      ]

      setupMockSdkClient(streamChunks)
      const adapter = new TestChatCompletionsAdapter(testConfig, 'test-model')

      const controller = new AbortController()
      const chunks: Array<AdapterYieldChunk> = []
      for await (const chunk of adapter.chatStream({
        threadId: 'thread-1',
        logger: testLogger,
        model: 'test-model',
        messages: [{ role: 'user', content: 'Hello' }],
        request: {
          headers: { 'X-Custom-Header': 'test-value' },
          signal: controller.signal,
        },
      })) {
        chunks.push(chunk)
      }

      // Verify second argument contains headers and signal
      const requestOptions = mockCreate.mock.calls[0]![1]
      expect(requestOptions).toBeDefined()
      expect(requestOptions!.headers).toEqual({
        'X-Custom-Header': 'test-value',
      })
      expect(requestOptions!.signal).toBe(controller.signal)
    })

    it('preserves caller-supplied runId on RUN_STARTED and RUN_FINISHED', async () => {
      const streamChunks = [
        {
          id: 'chatcmpl-123',
          model: 'test-model',
          choices: [{ delta: { content: 'Hi' }, finish_reason: null }],
        },
        {
          id: 'chatcmpl-123',
          model: 'test-model',
          choices: [{ delta: {}, finish_reason: 'stop' }],
        },
      ]

      setupMockSdkClient(streamChunks)
      const adapter = new TestChatCompletionsAdapter(testConfig, 'test-model')
      const chunks: Array<AdapterYieldChunk> = []

      for await (const chunk of adapter.chatStream({
        runId: 'run-from-client',
        threadId: 'thread-1',
        logger: testLogger,
        model: 'test-model',
        messages: [{ role: 'user', content: 'Hello' }],
      })) {
        chunks.push(chunk)
      }

      const runStarted = chunks.find((c) => c.type === EventType.RUN_STARTED)
      const runFinished = chunks.find((c) => c.type === EventType.RUN_FINISHED)
      expect(
        runStarted?.type === EventType.RUN_STARTED && runStarted.runId,
      ).toBe('run-from-client')
      expect(
        runFinished?.type === EventType.RUN_FINISHED && runFinished.runId,
      ).toBe('run-from-client')
    })
  })
})
