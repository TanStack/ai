import { beforeEach, describe, expect, it, vi } from 'vitest'
import { chat } from '@tanstack/ai'
import { resolveDebugOption } from '@tanstack/ai/adapter-internals'
import type { AdapterYieldChunk, ModelMessage } from '@tanstack/ai'
import { GeminiTextAdapter } from '../src/adapters/text'
import { InteractionsApiError } from '../src/client/interactions'

// Mock @google/genai with both the generateContent* surface (single-pass) and
// the interactions surface (agentic), so we can assert which one a given
// message routes to.
const mocks = vi.hoisted(() => ({
  generateContentStreamSpy: vi.fn(),
  interactionsCreateSpy: vi.fn(),
}))

vi.mock('../src/client', () => {
  const { generateContentStreamSpy, interactionsCreateSpy } = mocks
  class MockGoogleGenAI {
    public models = { generateContentStream: generateContentStreamSpy }
    get interactions() {
      return { create: interactionsCreateSpy }
    }
    constructor(_options: { apiKey: string }) {}
  }
  return {
    createGoogleGenAI: (
      options: ConstructorParameters<typeof MockGoogleGenAI>[0],
    ) => new MockGoogleGenAI(options),
  }
})

const createStream = (chunks: Array<Record<string, unknown>>) =>
  (async function* () {
    for (const chunk of chunks) yield chunk
  })()

const collect = async (stream: AsyncIterable<AdapterYieldChunk>) => {
  const chunks: Array<AdapterYieldChunk> = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

const videoMessage = (metadata?: Record<string, unknown>): ModelMessage => ({
  role: 'user',
  content: [
    { type: 'text', content: 'What happens in this video?' },
    {
      type: 'video',
      source: { type: 'url', value: 'files/abc', mimeType: 'video/mp4' },
      ...(metadata && { metadata }),
    },
  ],
})

describe.each(['gemini-3.8-flash', 'gemini-3.7-flash'] as const)(
  '%s agentic video routing',
  (model) => {
    beforeEach(() => vi.clearAllMocks())

    it('routes processing:"agentic" video parts through the Interactions API', async () => {
      mocks.interactionsCreateSpy.mockResolvedValue({
        status: 'completed',
        output_text: 'A guitar is played in a store.',
      })

      const adapter = new GeminiTextAdapter({ apiKey: 'k' }, model)
      const chunks = await collect(
        chat({
          threadId: 'thread-1',
          adapter,
          messages: [videoMessage({ processing: 'agentic' })],
        }),
      )

      expect(mocks.interactionsCreateSpy).toHaveBeenCalledTimes(1)
      expect(mocks.generateContentStreamSpy).not.toHaveBeenCalled()

      const payload = mocks.interactionsCreateSpy.mock.calls[0]![0]
      expect(payload.model).toBe(model)
      const videoBlock = payload.input[0].content.find(
        (c: { type: string }) => c.type === 'video',
      )
      expect(videoBlock.processing).toBe('agentic')

      const text = chunks
        .filter((c) => c.type === 'TEXT_MESSAGE_CONTENT')
        .map((c) => (c as { delta: string }).delta)
        .join('')
      expect(text).toBe('A guitar is played in a store.')
    })

    it('routes single-pass video parts through generateContentStream', async () => {
      mocks.generateContentStreamSpy.mockResolvedValue(
        createStream([
          {
            candidates: [
              { content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' },
            ],
            usageMetadata: { totalTokenCount: 1 },
          },
        ]),
      )

      const adapter = new GeminiTextAdapter({ apiKey: 'k' }, model)
      await collect(
        chat({ threadId: 'thread-1', adapter, messages: [videoMessage()] }),
      )

      expect(mocks.generateContentStreamSpy).toHaveBeenCalledTimes(1)
      expect(mocks.interactionsCreateSpy).not.toHaveBeenCalled()
    })

    it.each(['failed', 'cancelled', 'budget_exceeded'] as const)(
      'emits only RUN_ERROR, with usage, when the interaction is %s',
      async (status) => {
        mocks.interactionsCreateSpy.mockResolvedValue({
          id: 'int-1',
          status,
          output_text: '',
          usage: { total_input_tokens: 7, total_tokens: 7 },
        })

        const adapter = new GeminiTextAdapter({ apiKey: 'k' }, model)
        const chunks = await collect(
          adapter.chatStream({
            threadId: 'thread-1',
            model,
            messages: [videoMessage({ processing: 'agentic' })],
            logger: resolveDebugOption(false),
          }),
        )

        expect(chunks.map((c) => c.type)).toEqual(['RUN_ERROR'])
        expect(chunks[0]).toMatchObject({
          code: status,
          message: expect.stringContaining(status),
          usage: { promptTokens: 7, totalTokens: 7 },
        })
      },
    )

    it('keeps the HTTP status of a failed request on RUN_ERROR', async () => {
      mocks.interactionsCreateSpy.mockRejectedValueOnce(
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
        ),
      )

      const adapter = new GeminiTextAdapter({ apiKey: 'k' }, model)
      const chunks = await collect(
        adapter.chatStream({
          threadId: 'thread-1',
          model,
          messages: [videoMessage({ processing: 'agentic' })],
          logger: resolveDebugOption(false),
        }),
      )

      expect(chunks.map((c) => c.type)).toEqual(['RUN_ERROR'])
      expect(chunks[0]).toMatchObject({ status: 429 })
      expect(chunks[0]).not.toHaveProperty('errorType')
      expect(chunks[0]).not.toHaveProperty('requestId')
    })

    it('reports an incomplete interaction as finishReason "length"', async () => {
      mocks.interactionsCreateSpy.mockResolvedValue({
        status: 'incomplete',
        output_text: 'A guitar is',
      })

      const adapter = new GeminiTextAdapter({ apiKey: 'k' }, model)
      const chunks = await collect(
        adapter.chatStream({
          threadId: 'thread-1',
          model,
          messages: [videoMessage({ processing: 'agentic' })],
          logger: resolveDebugOption(false),
        }),
      )

      expect(chunks.find((c) => c.type === 'RUN_FINISHED')).toMatchObject({
        finishReason: 'length',
      })
    })

    it('reports the interaction usage on RUN_FINISHED', async () => {
      mocks.interactionsCreateSpy.mockResolvedValue({
        status: 'completed',
        output_text: 'ok',
        usage: {
          total_input_tokens: 7,
          total_output_tokens: 2,
          total_thought_tokens: 4,
          total_tokens: 13,
        },
      })

      const adapter = new GeminiTextAdapter({ apiKey: 'k' }, model)
      const chunks = await collect(
        adapter.chatStream({
          threadId: 'thread-1',
          model,
          messages: [videoMessage({ processing: 'agentic' })],
          logger: resolveDebugOption(false),
        }),
      )

      expect(chunks.find((c) => c.type === 'RUN_FINISHED')).toMatchObject({
        usage: {
          promptTokens: 7,
          // Output plus thought tokens. The reported total stays.
          completionTokens: 6,
          totalTokens: 13,
          completionTokensDetails: { reasoningTokens: 4 },
        },
      })
    })
  },
)
