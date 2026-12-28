/**
 * Unit tests for `OpenAIBaseResponsesTextAdapter.structuredOutputStream`.
 *
 * Mirrors the chat-completions structuredOutputStream tests but against the
 * Responses API event shape (`response.output_text.delta`, `response.completed`,
 * etc.). Pins the AG-UI lifecycle, the `text.format: json_schema` request
 * shape, error paths, and the per-chunk `logger.provider` debug emission.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { OpenAIBaseResponsesTextAdapter } from '../src/adapters/responses-text'
import OpenAI from 'openai'
import type { AdapterYieldChunk, JSONSchema } from '@tanstack/ai'
import { resolveDebugOption, type Logger } from '@tanstack/ai/adapter-internals'

/**
 * Signature of the OpenAI SDK's `responses.create`. Mirrors the narrowing
 * applied in the sibling chat-completions structured-output stream test:
 * collapse the streaming / non-streaming overload union to a single
 * params + options pair and return `unknown`, since the assertions live
 * on AG-UI events, not SDK structural types.
 */
type MockResponsesCreate = (
  params: OpenAI.Responses.ResponseCreateParams,
  options?: OpenAI.RequestOptions,
) => unknown

let mockCreate: ReturnType<typeof vi.fn<MockResponsesCreate>>

function makeStubClient(): OpenAI {
  const client = new OpenAI({ apiKey: 'test-api-key' })
  client.responses.create = ((
    params: OpenAI.Responses.ResponseCreateParams,
    options?: OpenAI.RequestOptions,
  ) => mockCreate(params, options)) as typeof client.responses.create
  return client
}

class TestAdapter extends OpenAIBaseResponsesTextAdapter<string> {
  constructor(model = 'test-model', name = 'openai-base-responses') {
    super(model, name, makeStubClient())
  }
}

function createAsyncIterable<T>(chunks: Array<T>): AsyncIterable<T> {
  return {
    async *[Symbol.asyncIterator]() {
      for (const c of chunks) yield c
    },
  }
}

function setupStreamingMock(chunks: Array<Record<string, unknown>>) {
  mockCreate = vi.fn().mockImplementation((params: { stream?: boolean }) => {
    if (!params.stream) {
      return Promise.resolve({ output: [], model: 'test-model' })
    }
    return Promise.resolve(createAsyncIterable(chunks))
  })
}

// Responses API event constructors. Field names mirror the openai SDK shape.
function eventCreated() {
  return { type: 'response.created', response: { model: 'test-model' } }
}
function eventOutputTextDelta(delta: string) {
  return { type: 'response.output_text.delta', delta }
}
function eventCompleted(
  usage: {
    input_tokens: number
    output_tokens: number
    total_tokens: number
  } = {
    input_tokens: 10,
    output_tokens: 20,
    total_tokens: 30,
  },
) {
  return {
    type: 'response.completed',
    response: { model: 'test-model', usage },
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

describe('OpenAIBaseResponsesTextAdapter.structuredOutputStream', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe('happy path', () => {
    it('emits RUN_STARTED → TEXT_MESSAGE_* → structured-output.complete → RUN_FINISHED', async () => {
      const json = '{"name":"John","age":30}'
      setupStreamingMock([
        eventCreated(),
        eventOutputTextDelta('{"name":'),
        eventOutputTextDelta('"John",'),
        eventOutputTextDelta('"age":30}'),
        eventCompleted(),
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

    it('finishes on response.completed without waiting for EOF (#1445)', async () => {
      const chunks = [
        eventCreated(),
        eventOutputTextDelta('{"name":"John","age":30}'),
        eventCompleted(),
      ]
      let returned = false
      const openStream: AsyncIterable<Record<string, unknown>> = {
        [Symbol.asyncIterator]() {
          let index = 0
          return {
            next() {
              if (index < chunks.length) {
                return Promise.resolve({ value: chunks[index++]!, done: false })
              }
              // The HTTP body stays open: no more events and no EOF.
              return new Promise(() => {})
            },
            return() {
              returned = true
              return Promise.resolve({ value: undefined, done: true })
            },
          }
        },
      }
      mockCreate = vi.fn().mockResolvedValue(openStream)
      const adapter = new TestAdapter()

      const outcome = await Promise.race([
        collect(
          adapter.structuredOutputStream!({
            chatOptions: {
              threadId: 'thread-1',
              model: 'test-model',
              messages: [{ role: 'user', content: 'extract' }],
              logger: testLogger,
            },
            outputSchema: personSchema,
          }),
        ),
        new Promise<'timeout'>((resolve) =>
          setTimeout(() => resolve('timeout'), 1000),
        ),
      ])

      expect(outcome).not.toBe('timeout')
      if (outcome !== 'timeout') {
        expect(outcome.at(-1)?.type).toBe('RUN_FINISHED')
      }
      expect(returned).toBe(true)
    })

    // response.reasoning.delta is the pre-2025-07 spec name for
    // response.reasoning_text.delta; providers frozen on the older spec
    // (e.g. Amazon Bedrock's Mantle endpoint serving Gemma) still emit it.
    it('streams reasoning from the legacy reasoning.delta and carries it on structured-output.complete', async () => {
      setupStreamingMock([
        eventCreated(),
        { type: 'response.reasoning.delta', delta: 'Comparing the fields.' },
        eventOutputTextDelta('{"name":"John","age":30}'),
        eventCompleted(),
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

      const reasoningContent = chunks.find(
        (c) => c.type === 'REASONING_MESSAGE_CONTENT',
      ) as { delta?: string } | undefined
      expect(reasoningContent?.delta).toBe('Comparing the fields.')

      const complete = chunks.find(
        (c) =>
          c.type === 'CUSTOM' &&
          (c as { name?: string }).name === 'structured-output.complete',
      ) as { value: { reasoning?: string } } | undefined
      expect(complete!.value.reasoning).toBe('Comparing the fields.')
    })

    it('timestamps lifecycle events when they are emitted', async () => {
      vi.useFakeTimers()
      try {
        vi.setSystemTime(1_000)
        setupStreamingMock([
          eventCreated(),
          eventOutputTextDelta('{"name":"John","age":30}'),
          eventCompleted(),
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

    it('sends text.format: { type: "json_schema", strict: true } in the request', async () => {
      setupStreamingMock([
        eventCreated(),
        eventOutputTextDelta('{"name":"X","age":1}'),
        eventCompleted(),
      ])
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
        text?: { format?: { type: string; strict: boolean; name: string } }
        tools?: unknown
      }
      expect(request.stream).toBe(true)
      expect(request.text?.format?.type).toBe('json_schema')
      expect(request.text?.format?.strict).toBe(true)
      // Tools must NOT be carried into the structured-output request.
      expect(request.tools).toBeUndefined()
    })

    it('forwards usage on the terminal RUN_FINISHED event', async () => {
      setupStreamingMock([
        eventCreated(),
        eventOutputTextDelta('{"name":"A","age":2}'),
        eventCompleted({
          input_tokens: 5,
          output_tokens: 8,
          total_tokens: 13,
        }),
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

      const finished = chunks.find((c) => c.type === 'RUN_FINISHED') as
        | {
            type: 'RUN_FINISHED'
            usage?: {
              promptTokens: number
              completionTokens: number
              totalTokens: number
            }
          }
        | undefined
      expect(finished).toBeDefined()
      expect(finished!.usage).toEqual({
        promptTokens: 5,
        completionTokens: 8,
        totalTokens: 13,
      })
    })
  })

  it('reports EOF without response.completed after valid JSON', async () => {
    setupStreamingMock([
      eventCreated(),
      eventOutputTextDelta('{"name":"John","age":30}'),
    ])

    const chunks = await collect(
      new TestAdapter().structuredOutputStream!({
        chatOptions: {
          threadId: 'thread-1',
          model: 'test-model',
          messages: [{ role: 'user', content: 'extract' }],
          logger: testLogger,
        },
        outputSchema: personSchema,
      }),
    )

    expect(chunks.some((chunk) => chunk.type === 'TEXT_MESSAGE_CONTENT')).toBe(
      true,
    )
    expect(chunks.at(-1)).toMatchObject({
      type: 'RUN_ERROR',
      code: 'incomplete-stream',
    })
    expect(
      chunks.some(
        (chunk) =>
          chunk.type === 'CUSTOM' &&
          chunk.name === 'structured-output.complete',
      ),
    ).toBe(false)
  })

  describe('error paths', () => {
    it('emits RUN_ERROR { code: "empty-response" } when no output_text.delta was received', async () => {
      setupStreamingMock([eventCreated(), eventCompleted()])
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

      const complete = chunks.find(
        (c) =>
          c.type === 'CUSTOM' &&
          (c as { name?: string }).name === 'structured-output.complete',
      )
      expect(complete).toBeUndefined()
    })

    it('emits RUN_ERROR { code: "parse-error" } when the accumulated JSON is malformed', async () => {
      setupStreamingMock([
        eventCreated(),
        eventOutputTextDelta('{not valid json'),
        eventCompleted(),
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

      const runError = chunks.find((c) => c.type === 'RUN_ERROR') as
        | { type: 'RUN_ERROR'; code?: string }
        | undefined
      expect(runError).toBeDefined()
      expect(runError!.code).toBe('parse-error')
    })

    it('keeps the refusal when the stream throws before the terminal event', async () => {
      mockCreate = vi.fn().mockResolvedValue(
        (async function* () {
          yield eventCreated()
          yield { type: 'response.refusal.delta', delta: 'cannot do this' }
          throw new Error('socket closed')
        })(),
      )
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

      const runErrors = chunks.filter((c) => c.type === 'RUN_ERROR')
      expect(runErrors).toHaveLength(1)
      expect(runErrors[0]).toMatchObject({
        code: 'refusal',
        message: 'Model refused: cannot do this',
      })
    })

    it('emits RUN_ERROR { code: "refusal" } on response.refusal.delta', async () => {
      setupStreamingMock([
        eventCreated(),
        { type: 'response.refusal.delta', delta: 'cannot do this' },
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

      const runError = chunks.find((c) => c.type === 'RUN_ERROR') as
        | { type: 'RUN_ERROR'; code?: string }
        | undefined
      expect(runError).toBeDefined()
      expect(runError!.code).toBe('refusal')
    })
    const firstPart = { item_id: 'msg_1', output_index: 0, content_index: 0 }
    const secondPart = { ...firstPart, content_index: 1 }
    const usageOf = {
      usage: { input_tokens: 10, output_tokens: 20, total_tokens: 30 },
    }
    it.each([
      [
        'refusal',
        [
          eventCreated(),
          { type: 'response.refusal.delta', delta: 'cannot ' },
          { type: 'response.refusal.delta', delta: 'do this' },
          eventCompleted(),
        ],
        'Model refused: cannot do this',
      ],
      [
        'refusal',
        [
          eventCreated(),
          { type: 'response.refusal.done', refusal: 'final text' },
          eventCompleted(),
        ],
        'Model refused: final text',
      ],
      [
        'refusal',
        [
          eventCreated(),
          { ...firstPart, type: 'response.refusal.delta', delta: 'First. ' },
          { ...secondPart, type: 'response.refusal.delta', delta: 'Draft.' },
          { ...secondPart, type: 'response.refusal.done', refusal: 'Final.' },
          eventCompleted(),
        ],
        'Model refused: First. Final.',
      ],
      [
        'refusal',
        [
          eventCreated(),
          { type: 'response.refusal.delta', delta: 'draft text' },
          { type: 'response.refusal.delta' },
          { type: 'response.refusal.done', refusal: '' },
          eventCompleted(),
        ],
        'Model refused: draft text',
      ],
      [
        'server_error',
        [
          eventCreated(),
          {
            type: 'response.failed',
            response: {
              model: 'test-model',
              error: { message: 'Server error', code: 'server_error' },
              ...usageOf,
            },
          },
        ],
        'Server error',
      ],
      [
        'max_tokens',
        [
          eventCreated(),
          eventOutputTextDelta('{"name":"A'),
          {
            type: 'response.incomplete',
            response: {
              model: 'test-model',
              incomplete_details: { reason: 'max_output_tokens' },
              ...usageOf,
            },
          },
        ],
        /cut off because the maximum token limit was reached/,
      ],
      [
        'incomplete',
        [
          eventCreated(),
          {
            type: 'response.incomplete',
            response: {
              model: 'test-model',
              incomplete_details: { reason: 'content_filter' },
              ...usageOf,
            },
          },
        ],
        /content_filter/,
      ],
      ['empty-response', [eventCreated(), eventCompleted()], /no content/],
      [
        'parse-error',
        [eventCreated(), eventOutputTextDelta('{not json'), eventCompleted()],
        /Failed to parse structured output as JSON/,
      ],
    ])(
      'keeps the response usage on the RUN_ERROR { code: "%s" }',
      async (code, streamChunks, message) => {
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

        expect(chunks.filter((c) => c.type === 'RUN_ERROR')).toHaveLength(1)
        expect(chunks.at(-1)).toMatchObject({
          type: 'RUN_ERROR',
          code,
          message,
          usage: { promptTokens: 10, completionTokens: 20, totalTokens: 30 },
        })
      },
    )
  })

  describe('debug logging', () => {
    it('invokes logger.provider once per SDK event', async () => {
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

      const events = [
        eventCreated(),
        eventOutputTextDelta('{"name":"X"'),
        eventOutputTextDelta(',"age":1}'),
        eventCompleted(),
      ]
      setupStreamingMock(events)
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

      const providerCalls = (
        debugLogger.debug as ReturnType<typeof vi.fn>
      ).mock.calls.filter(
        ([msg]) =>
          typeof msg === 'string' && msg.includes('tanstack-ai:provider'),
      )
      expect(providerCalls.length).toBe(events.length)
    })
  })
})
