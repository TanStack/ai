/**
 * Unit tests for `OpenAIBaseChatCompletionsTextAdapter.structuredOutputStream`.
 *
 * The base adapter's streaming structured-output path is shared by every
 * subclass (ai-openai, ai-grok, ai-groq). These tests pin the AG-UI lifecycle
 * around the SDK chunk loop, the `response_format: json_schema` request shape,
 * the parse-error / empty-content failure paths, and the per-chunk
 * `logger.provider` debug emission added alongside the streaming feature.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { OpenAIBaseChatCompletionsTextAdapter } from '../src/adapters/chat-completions-text'
import OpenAI from 'openai'
import type { AdapterYieldChunk, JSONSchema } from '@tanstack/ai'
import { resolveDebugOption, type Logger } from '@tanstack/ai/adapter-internals'

/**
 * Signature of the OpenAI SDK's `chat.completions.create`. See sibling
 * test `chat-completions-text.test.ts` for the rationale: we narrow the
 * union of streaming / non-streaming overloads down to a tuple the
 * `mockImplementation` of `vi.fn` can actually accept, and return
 * `unknown` because the test asserts on AG-UI events emitted by the
 * adapter rather than on SDK structural types.
 */
type MockChatCompletionCreate = (
  params: OpenAI.Chat.Completions.ChatCompletionCreateParams,
  options?: OpenAI.RequestOptions,
) => unknown

let mockCreate: ReturnType<typeof vi.fn<MockChatCompletionCreate>>

function makeStubClient(): OpenAI {
  const client = new OpenAI({ apiKey: 'test-api-key' })
  client.chat.completions.create = ((
    params: OpenAI.Chat.Completions.ChatCompletionCreateParams,
    options?: OpenAI.RequestOptions,
  ) => mockCreate(params, options)) as typeof client.chat.completions.create
  return client
}

class TestAdapter extends OpenAIBaseChatCompletionsTextAdapter<string> {
  constructor(model = 'test-model', name = 'openai-base') {
    super(model, name, makeStubClient())
  }
}

/** Create an async iterable over a fixed array. */
function createAsyncIterable<T>(chunks: Array<T>): AsyncIterable<T> {
  return {
    async *[Symbol.asyncIterator]() {
      for (const c of chunks) yield c
    },
  }
}

/** Wire `chat.completions.create` to yield `chunks` on the streaming path. */
function setupStreamingMock(chunks: Array<Record<string, unknown>>) {
  mockCreate = vi.fn().mockImplementation((params: { stream?: boolean }) => {
    if (!params.stream) {
      return Promise.resolve({ choices: [], model: 'test-model' })
    }
    return Promise.resolve(createAsyncIterable(chunks))
  })
}

/** Build a Chat Completions delta chunk with content. */
function deltaChunk(content: string, finishReason: string | null = null) {
  return {
    id: 'chatcmpl-1',
    model: 'test-model',
    choices: [{ delta: { content }, finish_reason: finishReason, index: 0 }],
  }
}

/** Build a chunk of a refusal, which OpenAI streams outside `content`. */
function refusalChunk(refusal: string) {
  return {
    id: 'chatcmpl-1',
    model: 'test-model',
    choices: [{ delta: { refusal }, finish_reason: null, index: 0 }],
  }
}

/** Terminal chunk (with usage). */
function finishChunk() {
  return {
    id: 'chatcmpl-1',
    model: 'test-model',
    choices: [{ delta: {}, finish_reason: 'stop', index: 0 }],
    usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
  }
}

/** Usage-only tail chunk (OpenAI include_usage). */
function usageOnlyChunk() {
  return {
    id: 'chatcmpl-1',
    model: 'test-model',
    choices: [],
    usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
  }
}

const personSchema: JSONSchema = {
  type: 'object',
  properties: {
    name: { type: 'string' },
    age: { type: 'number' },
  },
  required: ['name', 'age'],
  additionalProperties: false,
}

const testLogger = resolveDebugOption(false)

async function collect(
  stream: AsyncIterable<AdapterYieldChunk>,
): Promise<Array<AdapterYieldChunk>> {
  const out: Array<AdapterYieldChunk> = []
  for await (const c of stream) out.push(c)
  return out
}

describe('OpenAIBaseChatCompletionsTextAdapter.structuredOutputStream', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe('happy path', () => {
    it('emits RUN_STARTED → TEXT_MESSAGE_* → structured-output.complete → RUN_FINISHED', async () => {
      const json = '{"name":"John","age":30}'
      setupStreamingMock([
        deltaChunk('{"name":'),
        deltaChunk('"John",'),
        deltaChunk('"age":30}'),
        finishChunk(),
      ])
      const adapter = new TestAdapter()

      const chunks = await collect(
        adapter.structuredOutputStream!({
          chatOptions: {
            threadId: 'thread-1',
            model: 'test-model',
            messages: [{ role: 'user', content: 'extract' }],
            logger: testLogger,
          },
          outputSchema: personSchema,
        }),
      )

      const types = chunks.map((c) => c.type)
      expect(types[0]).toBe('RUN_STARTED')
      expect(types).toContain('TEXT_MESSAGE_START')
      expect(types).toContain('TEXT_MESSAGE_CONTENT')
      expect(types).toContain('TEXT_MESSAGE_END')
      expect(types).toContain('CUSTOM')
      expect(types[types.length - 1]).toBe('RUN_FINISHED')

      const complete = chunks.find(
        (c) =>
          c.type === 'CUSTOM' &&
          (c as { name?: string }).name === 'structured-output.complete',
      ) as { value: { object: unknown; raw: string } } | undefined
      expect(complete).toBeDefined()
      expect(complete!.value.object).toEqual({ name: 'John', age: 30 })
      expect(complete!.value.raw).toBe(json)
    })

    it('skips a usage-only chunk that has no choices field at all', async () => {
      setupStreamingMock([
        deltaChunk('{"name":"John","age":30}', 'stop'),
        {
          id: 'chatcmpl-1',
          model: 'test-model',
          usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
        },
      ])
      const adapter = new TestAdapter()

      const chunks = await collect(
        adapter.structuredOutputStream!({
          chatOptions: {
            threadId: 'thread-1',
            model: 'test-model',
            messages: [{ role: 'user', content: 'extract' }],
            logger: testLogger,
          },
          outputSchema: personSchema,
        }),
      )

      expect(chunks.find((c) => c.type === 'RUN_ERROR')).toBeUndefined()
      const complete = chunks.find(
        (c) =>
          c.type === 'CUSTOM' &&
          (c as { name?: string }).name === 'structured-output.complete',
      ) as { value: { object: unknown } } | undefined
      expect(complete?.value.object).toEqual({ name: 'John', age: 30 })
    })

    it('timestamps lifecycle events when they are emitted', async () => {
      vi.useFakeTimers()
      try {
        vi.setSystemTime(1_000)
        setupStreamingMock([
          deltaChunk('{"name":"John","age":30}'),
          finishChunk(),
        ])
        const adapter = new TestAdapter()
        const chunks: Array<AdapterYieldChunk> = []

        for await (const chunk of adapter.structuredOutputStream!({
          chatOptions: {
            threadId: 'thread-1',
            model: 'test-model',
            messages: [{ role: 'user', content: 'extract' }],
            logger: testLogger,
          },
          outputSchema: personSchema,
        })) {
          chunks.push(chunk)
          vi.advanceTimersByTime(1)
        }

        const timestamps = chunks
          .map((chunk) => chunk.timestamp)
          .filter(
            (timestamp): timestamp is number => typeof timestamp === 'number',
          )
        expect(timestamps).toHaveLength(chunks.length)
        expect(timestamps).toEqual([...timestamps].sort((a, b) => a - b))
        expect(timestamps.at(-1)).toBeGreaterThan(timestamps[0]!)
      } finally {
        vi.useRealTimers()
      }
    })

    it('preserves caller-supplied runId on RUN_STARTED and RUN_FINISHED', async () => {
      setupStreamingMock([
        deltaChunk('{"name":"John","age":30}'),
        finishChunk(),
      ])
      const adapter = new TestAdapter()

      const chunks = await collect(
        adapter.structuredOutputStream!({
          chatOptions: {
            runId: 'run-from-client',
            threadId: 'thread-1',
            model: 'test-model',
            messages: [{ role: 'user', content: 'extract' }],
            logger: testLogger,
          },
          outputSchema: personSchema,
        }),
      )

      const runStarted = chunks.find((c) => c.type === 'RUN_STARTED')
      const runFinished = chunks.find((c) => c.type === 'RUN_FINISHED')
      expect(
        runStarted?.type === 'RUN_STARTED' ? runStarted.runId : undefined,
      ).toBe('run-from-client')
      expect(
        runFinished?.type === 'RUN_FINISHED' ? runFinished.runId : undefined,
      ).toBe('run-from-client')
    })

    it('passes provider nulls through unchanged (engine un-widens, not the adapter)', async () => {
      // Mirror of the non-streaming `transformStructuredOutput` passthrough test
      // (`chat-completions-text.test.ts`) for the STREAMING path: the adapter no
      // longer strips nulls — strict-mode null-widening is undone precisely by
      // the engine, so a blind adapter-level strip would also destroy genuine
      // `.nullable()` nulls. Guards against the stream path regressing to a strip
      // while the non-stream path doesn't.
      const json = '{"name":"Alice","nickname":null}'
      setupStreamingMock([deltaChunk(json), finishChunk()])
      const adapter = new TestAdapter()

      const chunks = await collect(
        adapter.structuredOutputStream!({
          chatOptions: {
            threadId: 'thread-1',
            model: 'test-model',
            messages: [{ role: 'user', content: 'extract' }],
            logger: testLogger,
          },
          outputSchema: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              nickname: { type: 'string' },
            },
            required: ['name'],
            additionalProperties: false,
          },
        }),
      )

      const complete = chunks.find(
        (c) =>
          c.type === 'CUSTOM' &&
          (c as { name?: string }).name === 'structured-output.complete',
      ) as { value: { object: unknown } } | undefined
      expect(complete!.value.object).toEqual({ name: 'Alice', nickname: null })
    })

    it('sends response_format: { type: "json_schema", strict: true } in the request', async () => {
      setupStreamingMock([deltaChunk('{"name":"X","age":1}'), finishChunk()])
      const adapter = new TestAdapter()

      await collect(
        adapter.structuredOutputStream!({
          chatOptions: {
            threadId: 'thread-1',
            model: 'test-model',
            messages: [{ role: 'user', content: 'extract' }],
            logger: testLogger,
          },
          outputSchema: personSchema,
        }),
      )

      expect(mockCreate).toHaveBeenCalledTimes(1)
      const request = mockCreate.mock.calls[0]![0] as {
        stream?: boolean
        response_format?: {
          type: string
          json_schema: { name: string; strict: boolean }
        }
        tools?: unknown
      }
      expect(request.stream).toBe(true)
      expect(request.response_format?.type).toBe('json_schema')
      expect(request.response_format?.json_schema.strict).toBe(true)
      // Tools must NOT be carried into the structured-output request — they
      // can confuse strict-mode json_schema validation upstream.
      expect(request.tools).toBeUndefined()
    })

    it('sends json_object and the schema as one system prompt when modelOptions sets json_object', async () => {
      setupStreamingMock([deltaChunk('{"name":"X","age":1}'), finishChunk()])
      const adapter = new TestAdapter()

      await collect(
        adapter.structuredOutputStream!({
          chatOptions: {
            threadId: 'thread-1',
            model: 'test-model',
            messages: [{ role: 'user', content: 'extract' }],
            logger: testLogger,
            modelOptions: { response_format: { type: 'json_object' } },
            // A direct caller can also set it here; the prompt must not repeat.
            outputSchema: personSchema,
          },
          outputSchema: personSchema,
        }),
      )

      const request = mockCreate.mock.calls[0]![0] as {
        response_format?: { type: string; json_schema?: unknown }
        messages: Array<{ role: string; content: unknown }>
      }
      expect(request.response_format).toEqual({ type: 'json_object' })
      expect(request.messages.filter((m) => m.role === 'system')).toEqual([
        {
          role: 'system',
          content: expect.stringContaining(JSON.stringify(personSchema)),
        },
      ])
    })

    it('accumulates JSON text from deltas and emits exactly one structured-output.complete', async () => {
      setupStreamingMock([
        deltaChunk('{"name":"A"'),
        deltaChunk(',"age":7}'),
        finishChunk(),
      ])
      const adapter = new TestAdapter()

      const chunks = await collect(
        adapter.structuredOutputStream!({
          chatOptions: {
            threadId: 'thread-1',
            model: 'test-model',
            messages: [{ role: 'user', content: 'extract' }],
            logger: testLogger,
          },
          outputSchema: personSchema,
        }),
      )

      const completeEvents = chunks.filter(
        (c) =>
          c.type === 'CUSTOM' &&
          (c as { name?: string }).name === 'structured-output.complete',
      )
      expect(completeEvents.length).toBe(1)
      const value = (completeEvents[0] as { value: { object: unknown } }).value
      expect(value.object).toEqual({ name: 'A', age: 7 })
    })
  })

  describe('error paths', () => {
    // Issue #1426: `chat({ outputSchema })` takes this path, so a response
    // cut off at the output cap must say so, not report a parse error.
    it.each([
      ['truncated JSON', [deltaChunk('{"name":"A', 'length')]],
      ['no content', [deltaChunk('', 'length')]],
    ])(
      'emits RUN_ERROR { code: "max_tokens" } on finish_reason=length (%s)',
      async (_label, streamChunks) => {
        setupStreamingMock(streamChunks)
        const adapter = new TestAdapter()

        const chunks = await collect(
          adapter.structuredOutputStream!({
            chatOptions: {
              threadId: 'thread-1',
              model: 'test-model',
              messages: [{ role: 'user', content: 'extract' }],
              logger: testLogger,
            },
            outputSchema: personSchema,
          }),
        )

        const runError = chunks.find((c) => c.type === 'RUN_ERROR') as
          | { type: 'RUN_ERROR'; code?: string; message?: string }
          | undefined
        expect(runError?.code).toBe('max_tokens')
        expect(runError?.message).toMatch(
          /cut off because the maximum token limit was reached/,
        )
      },
    )

    it('emits RUN_ERROR { code: "empty-response" } when no content was produced', async () => {
      // Stream finishes with no text deltas at all (model returned nothing).
      setupStreamingMock([finishChunk()])
      const adapter = new TestAdapter()

      const chunks = await collect(
        adapter.structuredOutputStream!({
          chatOptions: {
            threadId: 'thread-1',
            model: 'test-model',
            messages: [{ role: 'user', content: 'extract' }],
            logger: testLogger,
          },
          outputSchema: personSchema,
        }),
      )

      const runError = chunks.find((c) => c.type === 'RUN_ERROR') as
        | { type: 'RUN_ERROR'; code?: string }
        | undefined
      expect(runError).toBeDefined()
      expect(runError!.code).toBe('empty-response')

      // No structured-output.complete should accompany the failure.
      const complete = chunks.find(
        (c) =>
          c.type === 'CUSTOM' &&
          (c as { name?: string }).name === 'structured-output.complete',
      )
      expect(complete).toBeUndefined()
    })

    it('emits RUN_ERROR { code: "refusal" } with the words of the refusal', async () => {
      setupStreamingMock([
        refusalChunk("I'm sorry, "),
        refusalChunk("I can't help with that."),
        finishChunk(),
      ])
      const adapter = new TestAdapter()

      const chunks = await collect(
        adapter.structuredOutputStream!({
          chatOptions: {
            threadId: 'thread-1',
            model: 'test-model',
            messages: [{ role: 'user', content: 'extract' }],
            logger: testLogger,
          },
          outputSchema: personSchema,
        }),
      )

      expect(chunks.at(-1)).toMatchObject({
        type: 'RUN_ERROR',
        code: 'refusal',
        message: "Model refused: I'm sorry, I can't help with that.",
        usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30 },
      })
    })

    it('emits RUN_ERROR { code: "parse-error" } when the accumulated JSON is malformed', async () => {
      setupStreamingMock([deltaChunk('{not valid json'), finishChunk()])
      const adapter = new TestAdapter()

      const chunks = await collect(
        adapter.structuredOutputStream!({
          chatOptions: {
            threadId: 'thread-1',
            model: 'test-model',
            messages: [{ role: 'user', content: 'extract' }],
            logger: testLogger,
          },
          outputSchema: personSchema,
        }),
      )

      const runError = chunks.find((c) => c.type === 'RUN_ERROR') as
        | { type: 'RUN_ERROR'; code?: string }
        | undefined
      expect(runError).toBeDefined()
      expect(runError!.code).toBe('parse-error')
    })
    it.each([
      ['max_tokens', [deltaChunk('{"name":"A', 'length'), usageOnlyChunk()]],
      ['empty-response', [finishChunk()]],
      ['parse-error', [deltaChunk('{not valid json'), finishChunk()]],
    ])(
      'keeps received usage on the RUN_ERROR { code: "%s" }',
      async (code, streamChunks) => {
        setupStreamingMock(streamChunks)
        const adapter = new TestAdapter()

        const chunks = await collect(
          adapter.structuredOutputStream!({
            chatOptions: {
              threadId: 'thread-1',
              model: 'test-model',
              messages: [{ role: 'user', content: 'extract' }],
              logger: testLogger,
            },
            outputSchema: personSchema,
          }),
        )

        expect(chunks.at(-1)).toMatchObject({
          type: 'RUN_ERROR',
          code,
          usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30 },
        })
      },
    )

    it('keeps received usage on the RUN_ERROR when the stream throws', async () => {
      mockCreate = vi.fn().mockResolvedValue({
        async *[Symbol.asyncIterator]() {
          yield finishChunk()
          throw new Error('Stream interrupted')
        },
      })
      const adapter = new TestAdapter()

      const chunks = await collect(
        adapter.structuredOutputStream!({
          chatOptions: {
            threadId: 'thread-1',
            model: 'test-model',
            messages: [{ role: 'user', content: 'extract' }],
            logger: testLogger,
          },
          outputSchema: personSchema,
        }),
      )

      expect(chunks.at(-1)).toMatchObject({
        type: 'RUN_ERROR',
        message: 'Stream interrupted',
        usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30 },
      })
    })
  })

  describe('debug logging', () => {
    it('invokes logger.provider once per SDK chunk', async () => {
      const debugLogger: Logger = {
        debug: vi.fn(),
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
      }
      const verboseLogger = resolveDebugOption({
        logger: debugLogger,
        provider: true,
        request: false,
        errors: false,
      })

      setupStreamingMock([
        deltaChunk('{"name":"X"'),
        deltaChunk(',"age":1}'),
        finishChunk(),
      ])
      const adapter = new TestAdapter()

      await collect(
        adapter.structuredOutputStream!({
          chatOptions: {
            threadId: 'thread-1',
            model: 'test-model',
            messages: [{ role: 'user', content: 'extract' }],
            logger: verboseLogger,
          },
          outputSchema: personSchema,
        }),
      )

      // 3 SDK chunks → 3 provider log calls. Route into `Logger.debug` via
      // InternalLogger; filter to only the provider-category messages.
      const providerCalls = (
        debugLogger.debug as ReturnType<typeof vi.fn>
      ).mock.calls.filter(
        ([msg]) =>
          typeof msg === 'string' && msg.includes('tanstack-ai:provider'),
      )
      expect(providerCalls.length).toBe(3)
    })
  })
})
