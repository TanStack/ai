import type { TokenUsage } from '@tanstack/ai'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { chat } from '@tanstack/ai'
import { GeminiTextAdapter } from '../src/adapters/text'
import { buildGeminiInteractionsUsage } from '../src/usage'
import type { AdapterYieldChunk } from '@tanstack/ai'

/** `chat()` restores a TokenUsage object on RUN_FINISHED. */
function tokenUsageOf(chunk: unknown): TokenUsage | undefined {
  if (typeof chunk !== 'object' || chunk === null || !('usage' in chunk)) {
    return undefined
  }
  const usage = chunk.usage
  if (
    typeof usage !== 'object' ||
    usage === null ||
    Array.isArray(usage) ||
    !('promptTokens' in usage)
  ) {
    return undefined
  }
  return usage as TokenUsage
}

const mocks = vi.hoisted(() => {
  return {
    constructorSpy: vi.fn<(options: { apiKey: string }) => void>(),
    generateContentStreamSpy: vi.fn(),
  }
})

vi.mock('../src/client', () => {
  const { constructorSpy, generateContentStreamSpy } = mocks
  class MockGoogleGenAI {
    public models = {
      generateContentStream: generateContentStreamSpy,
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
  new GeminiTextAdapter({ apiKey: 'test-key' }, 'gemini-2.5-pro')

function createMockStream(
  chunks: Array<Record<string, unknown>>,
): AsyncIterable<Record<string, unknown>> {
  return {
    // eslint-disable-next-line @typescript-eslint/require-await
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) {
        yield chunk
      }
    },
  }
}

describe('Gemini usage extraction', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('extracts basic token usage from usageMetadata', async () => {
    const mockStream = createMockStream([
      {
        candidates: [
          {
            content: {
              parts: [{ text: 'Hello world' }],
            },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: {
          promptTokenCount: 100,
          candidatesTokenCount: 50,
          totalTokenCount: 150,
        },
      },
    ])

    mocks.generateContentStreamSpy.mockResolvedValueOnce(mockStream)

    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of chat({
      threadId: 'thread-1',
      adapter: createAdapter(),
      messages: [{ role: 'user', content: 'Hello' }],
    })) {
      chunks.push(chunk)
    }

    const doneChunk = chunks.find((c) => c.type === 'RUN_FINISHED')
    expect(doneChunk).toBeDefined()
    expect(doneChunk?.usage).toMatchObject({
      promptTokens: 100,
      completionTokens: 50,
      totalTokens: 150,
    })
  })

  it('extracts cached content token count', async () => {
    const mockStream = createMockStream([
      {
        candidates: [
          {
            content: {
              parts: [{ text: 'Hello world' }],
            },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: {
          promptTokenCount: 100,
          candidatesTokenCount: 50,
          totalTokenCount: 150,
          cachedContentTokenCount: 25,
        },
      },
    ])

    mocks.generateContentStreamSpy.mockResolvedValueOnce(mockStream)

    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of chat({
      threadId: 'thread-1',
      adapter: createAdapter(),
      messages: [{ role: 'user', content: 'Hello' }],
    })) {
      chunks.push(chunk)
    }

    const doneChunk = chunks.find((c) => c.type === 'RUN_FINISHED')
    expect(doneChunk).toBeDefined()
    expect(tokenUsageOf(doneChunk)?.promptTokensDetails).toMatchObject({
      cachedTokens: 25,
    })
  })

  it('extracts thoughts/reasoning tokens', async () => {
    const mockStream = createMockStream([
      {
        candidates: [
          {
            content: {
              parts: [{ text: 'Hello world' }],
            },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: {
          promptTokenCount: 100,
          candidatesTokenCount: 50,
          totalTokenCount: 150,
          thoughtsTokenCount: 30,
        },
      },
    ])

    mocks.generateContentStreamSpy.mockResolvedValueOnce(mockStream)

    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of chat({
      threadId: 'thread-1',
      adapter: createAdapter(),
      messages: [{ role: 'user', content: 'Hello' }],
    })) {
      chunks.push(chunk)
    }

    const doneChunk = chunks.find((c) => c.type === 'RUN_FINISHED')
    expect(doneChunk).toBeDefined()
    expect(tokenUsageOf(doneChunk)?.completionTokensDetails).toMatchObject({
      reasoningTokens: 30,
    })
  })

  it('counts thoughts tokens in completionTokens', async () => {
    const mockStream = createMockStream([
      {
        candidates: [
          {
            content: {
              parts: [{ text: 'Hello world' }],
            },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: {
          promptTokenCount: 100,
          candidatesTokenCount: 50,
          thoughtsTokenCount: 30,
          totalTokenCount: 180,
        },
      },
    ])

    mocks.generateContentStreamSpy.mockResolvedValueOnce(mockStream)

    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of chat({
      threadId: 'thread-1',
      adapter: createAdapter(),
      messages: [{ role: 'user', content: 'Hello' }],
    })) {
      chunks.push(chunk)
    }

    const doneChunk = chunks.find((c) => c.type === 'RUN_FINISHED')
    expect(tokenUsageOf(doneChunk)).toMatchObject({
      promptTokens: 100,
      completionTokens: 80,
      totalTokens: 180,
      completionTokensDetails: { reasoningTokens: 30 },
    })
  })

  it('extracts modality token breakdown for prompt', async () => {
    const mockStream = createMockStream([
      {
        candidates: [
          {
            content: {
              parts: [{ text: 'Hello world' }],
            },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: {
          promptTokenCount: 150,
          candidatesTokenCount: 50,
          totalTokenCount: 200,
          promptTokensDetails: [
            { modality: 'TEXT', tokenCount: 100 },
            { modality: 'IMAGE', tokenCount: 50 },
          ],
        },
      },
    ])

    mocks.generateContentStreamSpy.mockResolvedValueOnce(mockStream)

    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of chat({
      threadId: 'thread-1',
      adapter: createAdapter(),
      messages: [{ role: 'user', content: 'Hello' }],
    })) {
      chunks.push(chunk)
    }

    const doneChunk = chunks.find((c) => c.type === 'RUN_FINISHED')
    expect(doneChunk).toBeDefined()
    expect(tokenUsageOf(doneChunk)?.promptTokensDetails).toMatchObject({
      textTokens: 100,
      imageTokens: 50,
    })
  })

  it('extracts modality token breakdown for completion', async () => {
    const mockStream = createMockStream([
      {
        candidates: [
          {
            content: {
              parts: [{ text: 'Hello world' }],
            },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: {
          promptTokenCount: 100,
          candidatesTokenCount: 80,
          totalTokenCount: 180,
          candidatesTokensDetails: [
            { modality: 'TEXT', tokenCount: 50 },
            { modality: 'AUDIO', tokenCount: 30 },
          ],
        },
      },
    ])

    mocks.generateContentStreamSpy.mockResolvedValueOnce(mockStream)

    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of chat({
      threadId: 'thread-1',
      adapter: createAdapter(),
      messages: [{ role: 'user', content: 'Hello' }],
    })) {
      chunks.push(chunk)
    }

    const doneChunk = chunks.find((c) => c.type === 'RUN_FINISHED')
    expect(doneChunk).toBeDefined()
    expect(tokenUsageOf(doneChunk)?.completionTokensDetails).toMatchObject({
      textTokens: 50,
      audioTokens: 30,
    })
  })

  it('extracts provider-specific traffic type', async () => {
    const mockStream = createMockStream([
      {
        candidates: [
          {
            content: {
              parts: [{ text: 'Hello world' }],
            },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: {
          promptTokenCount: 100,
          candidatesTokenCount: 50,
          totalTokenCount: 150,
          trafficType: 'ON_DEMAND',
        },
      },
    ])

    mocks.generateContentStreamSpy.mockResolvedValueOnce(mockStream)

    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of chat({
      threadId: 'thread-1',
      adapter: createAdapter(),
      messages: [{ role: 'user', content: 'Hello' }],
    })) {
      chunks.push(chunk)
    }

    const doneChunk = chunks.find((c) => c.type === 'RUN_FINISHED')
    expect(doneChunk).toBeDefined()
    expect(tokenUsageOf(doneChunk)?.providerUsageDetails).toMatchObject({
      trafficType: 'ON_DEMAND',
    })
  })

  it('extracts tool use prompt token count', async () => {
    const mockStream = createMockStream([
      {
        candidates: [
          {
            content: {
              parts: [{ text: 'Hello world' }],
            },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: {
          promptTokenCount: 100,
          candidatesTokenCount: 50,
          totalTokenCount: 150,
          toolUsePromptTokenCount: 20,
        },
      },
    ])

    mocks.generateContentStreamSpy.mockResolvedValueOnce(mockStream)

    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of chat({
      threadId: 'thread-1',
      adapter: createAdapter(),
      messages: [{ role: 'user', content: 'Hello' }],
    })) {
      chunks.push(chunk)
    }

    const doneChunk = chunks.find((c) => c.type === 'RUN_FINISHED')
    expect(doneChunk).toBeDefined()
    expect(tokenUsageOf(doneChunk)?.providerUsageDetails).toMatchObject({
      toolUsePromptTokenCount: 20,
    })
  })

  it('counts tool-use prompt tokens in promptTokens', async () => {
    const mockStream = createMockStream([
      {
        candidates: [
          {
            content: {
              parts: [{ text: 'Hello world' }],
            },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: {
          promptTokenCount: 100,
          candidatesTokenCount: 50,
          toolUsePromptTokenCount: 20,
          totalTokenCount: 170,
        },
      },
    ])

    mocks.generateContentStreamSpy.mockResolvedValueOnce(mockStream)

    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of chat({
      threadId: 'thread-1',
      adapter: createAdapter(),
      messages: [{ role: 'user', content: 'Hello' }],
    })) {
      chunks.push(chunk)
    }

    const doneChunk = chunks.find((c) => c.type === 'RUN_FINISHED')
    expect(doneChunk?.usage).toMatchObject({
      promptTokens: 120,
      completionTokens: 50,
      totalTokens: 170,
    })
  })

  it('handles response with no usage metadata', async () => {
    const mockStream = createMockStream([
      {
        candidates: [
          {
            content: {
              parts: [{ text: 'Hello world' }],
            },
            finishReason: 'STOP',
          },
        ],
        // No usageMetadata
      },
    ])

    mocks.generateContentStreamSpy.mockResolvedValueOnce(mockStream)

    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of chat({
      threadId: 'thread-1',
      adapter: createAdapter(),
      messages: [{ role: 'user', content: 'Hello' }],
    })) {
      chunks.push(chunk)
    }

    const doneChunk = chunks.find((c) => c.type === 'RUN_FINISHED')
    expect(doneChunk).toBeDefined()
    // When no usageMetadata is provided, usage is undefined
    expect(doneChunk?.usage).toBeUndefined()
  })
})

describe('buildGeminiInteractionsUsage', () => {
  it('counts thought tokens in completionTokens, as generateContent does', () => {
    expect(
      buildGeminiInteractionsUsage({
        total_input_tokens: 10,
        total_output_tokens: 20,
        total_thought_tokens: 30,
      }),
    ).toEqual({
      promptTokens: 10,
      completionTokens: 50,
      totalTokens: 60,
      completionTokensDetails: { reasoningTokens: 30 },
    })
  })
})
