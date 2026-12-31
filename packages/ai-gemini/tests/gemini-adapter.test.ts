import { describe, it, expect, beforeEach, vi } from 'vitest'
import { z } from 'zod'
import { CONTEXT_OVERFLOW_CODE, EventType, chat, summarize } from '@tanstack/ai'
import { resolveDebugOption } from '@tanstack/ai/adapter-internals'
import type { AdapterYieldChunk, Tool } from '@tanstack/ai'
import {
  Type,
  type HarmBlockThreshold,
  type HarmCategory,
  type SafetySetting,
} from '@google/genai'
import { GeminiTextAdapter } from '../src/adapters/text'
import { ApiError } from '../src/client/api'
import { codeExecutionTool, googleSearchTool } from '../src/tools'
import { createGeminiSummarize } from '../src/adapters/summarize'
import type { GeminiTextProviderOptions } from '../src/adapters/text'
import type { Schema } from '@google/genai'

const mocks = vi.hoisted(() => {
  return {
    constructorSpy: vi.fn<(options: { apiKey: string }) => void>(),
    generateContentSpy: vi.fn(),
    generateContentStreamSpy: vi.fn(),
    getGenerativeModelSpy: vi.fn(),
  }
})

vi.mock('../src/client', () => {
  const {
    constructorSpy,
    generateContentSpy,
    generateContentStreamSpy,
    getGenerativeModelSpy,
  } = mocks
  class MockGoogleGenAI {
    public models = {
      generateContent: generateContentSpy,
      generateContentStream: generateContentStreamSpy,
    }

    public getGenerativeModel = getGenerativeModelSpy

    public vertexai: boolean

    constructor(options: { apiKey: string; vertexai?: boolean }) {
      constructorSpy(options)
      this.vertexai = options.vertexai === true
    }
  }

  return {
    createGoogleGenAI: (
      options: ConstructorParameters<typeof MockGoogleGenAI>[0],
    ) => new MockGoogleGenAI(options),
  }
})

const createTextAdapter = () =>
  new GeminiTextAdapter({ apiKey: 'test-key' }, 'gemini-2.5-pro')
const createSummarizeAdapter = () =>
  createGeminiSummarize('test-key', 'gemini-2.5-flash')

const weatherTool: Tool = {
  name: 'lookup_weather',
  description: 'Return the weather for a location',
}

const computerTool: Tool = {
  name: 'computer',
  description: 'Use a computer',
  metadata: {
    __kind: 'computer_use',
    display: { width: 100, height: 100 },
    environment: 'browser',
    capabilities: { zoom: false, cursorPosition: false },
  },
}

const createStream = (chunks: Array<Record<string, unknown>>) => {
  return (async function* () {
    for (const chunk of chunks) {
      yield chunk
    }
  })()
}

const testLogger = resolveDebugOption(false)

const cityJsonSchema = {
  type: 'object',
  properties: { city: { type: 'string' } },
}

const cityStreamChunks = [
  {
    candidates: [{ content: { parts: [{ text: '{"city":' }] } }],
  },
  {
    candidates: [
      {
        content: { parts: [{ text: '"Madrid"}' }] },
        finishReason: 'STOP',
      },
    ],
    usageMetadata: { totalTokenCount: 4 },
  },
]

const collectChunks = async (stream: AsyncIterable<AdapterYieldChunk>) => {
  const chunks: Array<AdapterYieldChunk> = []
  for await (const chunk of stream) {
    chunks.push(chunk)
  }
  return chunks
}

const structuredCompleteEvent = (events: Array<AdapterYieldChunk>) =>
  events.find(
    (event) =>
      event.type === EventType.CUSTOM &&
      event.name === 'structured-output.complete',
  )

const runErrorEvent = (events: Array<AdapterYieldChunk>) =>
  events.find((event) => event.type === EventType.RUN_ERROR)

describe('GeminiAdapter through AI', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('maps provider options for chat streaming', async () => {
    const streamChunks = [
      {
        candidates: [
          {
            content: {
              parts: [{ text: 'Sunny skies ahead' }],
            },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: {
          promptTokenCount: 3,
          candidatesTokenCount: 1,
          totalTokenCount: 4,
        },
      },
    ]

    mocks.generateContentStreamSpy.mockResolvedValue(createStream(streamChunks))

    const adapter = createTextAdapter()

    // Consume the stream to trigger the API call
    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'How is the weather in Madrid?' }],
      modelOptions: {
        topK: 9,
        temperature: 0.4,
        topP: 0.8,
        maxOutputTokens: 256,
      },
      tools: [weatherTool],
    })) {
      /* consume stream */
    }

    expect(mocks.generateContentStreamSpy).toHaveBeenCalledTimes(1)
    const [payload] = mocks.generateContentStreamSpy.mock.calls[0]!
    expect(payload.model).toBe('gemini-2.5-pro')
    expect(payload.config).toMatchObject({
      temperature: 0.4,
      topP: 0.8,
      maxOutputTokens: 256,
      topK: 9,
    })
    expect(payload.config?.tools?.[0]?.functionDeclarations?.[0]?.name).toBe(
      'lookup_weather',
    )
    expect(payload.contents).toEqual([
      {
        role: 'user',
        parts: [{ text: 'How is the weather in Madrid?' }],
      },
    ])
  })

  it('reads sampling options (temperature, topP, maxOutputTokens) from modelOptions', async () => {
    const streamChunks = [
      {
        candidates: [
          {
            content: { parts: [{ text: 'ok' }] },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: { totalTokenCount: 1 },
      },
    ]

    mocks.generateContentStreamSpy.mockResolvedValue(createStream(streamChunks))

    const adapter = createTextAdapter()

    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      modelOptions: {
        temperature: 0.6,
        topP: 0.95,
        maxOutputTokens: 512,
      },
    })) {
      /* consume stream */
    }

    expect(mocks.generateContentStreamSpy).toHaveBeenCalledTimes(1)
    const [payload] = mocks.generateContentStreamSpy.mock.calls[0]!
    expect(payload.config.temperature).toBe(0.6)
    expect(payload.config.topP).toBe(0.95)
    expect(payload.config.maxOutputTokens).toBe(512)
  })

  it("forwards the caller's abort signal as config.abortSignal (#1374)", async () => {
    const streamChunks = [
      {
        candidates: [
          { content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' },
        ],
        usageMetadata: { totalTokenCount: 1 },
      },
    ]

    mocks.generateContentStreamSpy.mockResolvedValue(createStream(streamChunks))

    const adapter = createTextAdapter()
    const abortController = new AbortController()

    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
      abortController,
    })) {
      /* consume stream */
    }

    expect(mocks.generateContentStreamSpy).toHaveBeenCalledTimes(1)
    const [payload] = mocks.generateContentStreamSpy.mock.calls[0]!
    // chat() links the caller signal with middleware ctx.abort(), so the SDK
    // gets a linked signal that aborts with the caller.
    const sdkSignal: AbortSignal = payload.config.abortSignal
    expect(sdkSignal.aborted).toBe(false)
    abortController.abort()
    expect(sdkSignal.aborted).toBe(true)
  })

  it('omits config.abortSignal when no abort controller is supplied', async () => {
    const streamChunks = [
      {
        candidates: [
          { content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' },
        ],
        usageMetadata: { totalTokenCount: 1 },
      },
    ]

    mocks.generateContentStreamSpy.mockResolvedValue(createStream(streamChunks))

    const adapter = createTextAdapter()

    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'hi' }],
    })) {
      /* consume stream */
    }

    const [payload] = mocks.generateContentStreamSpy.mock.calls[0]!
    expect(payload.config.abortSignal).toBeUndefined()
  })

  it('joins object-form systemPrompts into systemInstruction and drops foreign metadata', async () => {
    const streamChunks = [
      {
        candidates: [
          {
            content: { parts: [{ text: 'ok' }] },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: { totalTokenCount: 1 },
      },
    ]

    mocks.generateContentStreamSpy.mockResolvedValue(createStream(streamChunks))

    const adapter = createTextAdapter()

    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'Hi' }],
      systemPrompts: [
        'plain',
        { content: 'object-form' },
        // `metadata` on a Gemini chat is `never` at the type level; the cast
        // models a stale call site reaching the adapter via JS / `as any`.
        // The adapter must still produce the expected systemInstruction
        // string and never leak the foreign field anywhere on the payload.
        // Under `exactOptionalPropertyTypes`, even the inner `as any` is
        // rejected (an optional `never` field can't accept anything), so the
        // whole entry is cast to model the bypass.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        {
          content: 'with-foreign-meta',
          metadata: { cache_control: {} },
        } as any,
      ],
    })) {
      /* consume stream */
    }

    const [payload] = mocks.generateContentStreamSpy.mock.calls[0]!
    expect(payload.config.systemInstruction).toBe(
      'plain\nobject-form\nwith-foreign-meta',
    )
    // Foreign metadata never reaches the wire.
    expect(JSON.stringify(payload)).not.toContain('cache_control')
  })

  it('maps every common and provider option into the Gemini payload', async () => {
    const streamChunks = [
      {
        candidates: [
          {
            content: {
              parts: [{ text: '' }],
            },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: undefined,
      },
    ]

    mocks.generateContentStreamSpy.mockResolvedValue(createStream(streamChunks))

    const safetySettings: SafetySetting[] = [
      {
        category: 'HARM_CATEGORY_HATE_SPEECH' as HarmCategory,
        threshold: 'BLOCK_LOW_AND_ABOVE' as HarmBlockThreshold,
      },
    ]

    const responseSchema: Schema = {
      type: Type.OBJECT,
      properties: {
        summary: { type: Type.STRING },
      },
    }

    const responseJsonSchema: Schema = {
      type: Type.OBJECT,
      properties: {
        ok: { type: Type.BOOLEAN },
      },
    }

    const providerOptions: GeminiTextProviderOptions = {
      safetySettings,
      temperature: 0.61,
      topP: 0.37,
      maxOutputTokens: 512,
      stopSequences: ['<done>', '###'],
      responseMimeType: 'application/json',
      responseSchema,
      responseJsonSchema,
      responseModalities: ['TEXT'],
      candidateCount: 2,
      topK: 6,
      seed: 7,
      presencePenalty: 0.2,
      frequencyPenalty: 0.4,
      responseLogprobs: true,
      logprobs: 3,
      enableEnhancedCivicAnswers: true,
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: {
            voiceName: 'Studio',
          },
        },
      },
      imageConfig: {
        aspectRatio: '1:1',
      },
      cachedContent: 'cachedContents/weather-context',
    } as const

    const adapter = createTextAdapter()

    // Consume the stream to trigger the API call
    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'Provide structured response' }],
      systemPrompts: ['Stay concise', 'Return JSON'],
      modelOptions: providerOptions,
      reasoning: { level: 'minimal', budgetTokens: 128 },
    })) {
      /* consume stream */
    }

    expect(mocks.generateContentStreamSpy).toHaveBeenCalledTimes(1)
    const [payload] = mocks.generateContentStreamSpy.mock.calls[0]!
    const config = payload.config

    expect(config.temperature).toBe(0.61)
    expect(config.topP).toBe(0.37)
    expect(config.maxOutputTokens).toBe(512)
    expect(config.cachedContent).toBe(providerOptions.cachedContent)
    expect(config.safetySettings).toEqual(providerOptions.safetySettings)
    expect(config.stopSequences).toEqual(providerOptions?.stopSequences)
    expect(config.responseMimeType).toBe(providerOptions?.responseMimeType)
    expect(config.responseSchema).toEqual(providerOptions?.responseSchema)
    expect(config.responseJsonSchema).toEqual(
      providerOptions?.responseJsonSchema,
    )
    expect(config.responseModalities).toEqual(
      providerOptions?.responseModalities,
    )
    expect(config.candidateCount).toBe(providerOptions?.candidateCount)
    expect(config.topK).toBe(providerOptions?.topK)
    expect(config.seed).toBe(providerOptions?.seed)
    expect(config.presencePenalty).toBe(providerOptions?.presencePenalty)
    expect(config.frequencyPenalty).toBe(providerOptions?.frequencyPenalty)
    expect(config.responseLogprobs).toBe(providerOptions?.responseLogprobs)
    expect(config.logprobs).toBe(providerOptions?.logprobs)
    expect(config.enableEnhancedCivicAnswers).toBe(
      providerOptions?.enableEnhancedCivicAnswers,
    )
    expect(config.speechConfig).toEqual(providerOptions?.speechConfig)
    expect(config.thinkingConfig).toEqual({
      includeThoughts: true,
      thinkingBudget: 128,
    })
    expect(config.imageConfig).toEqual(providerOptions?.imageConfig)
  })

  it('reports content_filter over tool_calls when a filter stops a tool call', async () => {
    mocks.generateContentStreamSpy.mockResolvedValueOnce(
      createStream([
        {
          candidates: [
            {
              content: {
                parts: [
                  {
                    functionCall: {
                      id: 'call_1',
                      name: 'lookup_weather',
                      args: { location: 'Berlin' },
                    },
                  },
                ],
              },
              finishReason: 'SAFETY',
            },
          ],
        },
      ]),
    )

    const chunks = await collectChunks(
      createTextAdapter().chatStream({
        threadId: 'filtered-thread',
        model: 'gemini-2.5-pro',
        logger: testLogger,
        messages: [{ role: 'user', content: 'Weather?' }],
      }),
    )

    expect(
      chunks.filter((chunk) => chunk.type === 'TOOL_CALL_END'),
    ).toHaveLength(1)
    expect(
      chunks.filter((chunk) => chunk.type === 'TEXT_MESSAGE_START'),
    ).toHaveLength(0)
    expect(chunks.filter((chunk) => chunk.type === 'RUN_FINISHED')).toEqual([
      expect.objectContaining({ finishReason: 'content_filter' }),
    ])
  })

  it('keeps OTHER as a normal stop', async () => {
    mocks.generateContentStreamSpy.mockResolvedValueOnce(
      createStream([
        { candidates: [{ content: { parts: [] }, finishReason: 'OTHER' }] },
      ]),
    )

    const chunks = await collectChunks(
      createTextAdapter().chatStream({
        threadId: 'other-thread',
        model: 'gemini-2.5-pro',
        logger: testLogger,
        messages: [{ role: 'user', content: 'Hi' }],
      }),
    )

    expect(chunks.filter((chunk) => chunk.type === 'RUN_FINISHED')).toEqual([
      expect.objectContaining({ finishReason: 'stop' }),
    ])
  })

  it.each([
    'SAFETY',
    'RECITATION',
    'BLOCKLIST',
    'PROHIBITED_CONTENT',
    'SPII',
    'IMAGE_SAFETY',
    'IMAGE_PROHIBITED_CONTENT',
    'IMAGE_RECITATION',
  ])('reports %s as content_filter', async (finishReason) => {
    mocks.generateContentStreamSpy.mockResolvedValueOnce(
      createStream([
        { candidates: [{ content: { parts: [{ text: 'Partial' }] } }] },
        {
          candidates: [{ content: { parts: [] }, finishReason }],
          usageMetadata: {
            promptTokenCount: 4,
            candidatesTokenCount: 2,
            totalTokenCount: 6,
          },
        },
      ]),
    )

    const chunks = await collectChunks(
      createTextAdapter().chatStream({
        threadId: 'filtered-thread',
        model: 'gemini-2.5-pro',
        logger: testLogger,
        messages: [{ role: 'user', content: 'Continue' }],
      }),
    )

    expect(chunks.filter((chunk) => chunk.type === 'RUN_ERROR')).toHaveLength(0)
    expect(chunks.filter((chunk) => chunk.type === 'RUN_FINISHED')).toEqual([
      expect.objectContaining({
        finishReason: 'content_filter',
        metadata: expect.objectContaining({ providerStopReason: finishReason }),
        usage: expect.objectContaining({
          promptTokens: 4,
          completionTokens: 2,
          totalTokens: 6,
        }),
      }),
    ])
    expect(
      chunks.findIndex((chunk) => chunk.type === 'TEXT_MESSAGE_END'),
    ).toBeLessThan(chunks.findIndex((chunk) => chunk.type === 'RUN_FINISHED'))
  })

  it('streams chat chunks using mapped provider config', async () => {
    const streamChunks = [
      {
        candidates: [
          {
            content: {
              parts: [{ text: 'Partly ' }],
            },
          },
        ],
      },
      {
        candidates: [
          {
            content: {
              parts: [{ text: 'cloudy' }],
            },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: {
          promptTokenCount: 4,
          candidatesTokenCount: 2,
          totalTokenCount: 6,
        },
      },
    ]

    mocks.generateContentStreamSpy.mockResolvedValue(createStream(streamChunks))

    const adapter = createTextAdapter()
    const received: AdapterYieldChunk[] = []
    for await (const chunk of chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'Tell me a joke' }],
      modelOptions: {
        topK: 3,
        temperature: 0.2,
      },
    })) {
      received.push(chunk)
    }

    expect(mocks.generateContentStreamSpy).toHaveBeenCalledTimes(1)
    const [streamPayload] = mocks.generateContentStreamSpy.mock.calls[0]!
    expect(streamPayload.config?.topK).toBe(3)

    // AG-UI events: RUN_STARTED, STEP_STARTED, TEXT_MESSAGE_START, TEXT_MESSAGE_CONTENT..., TEXT_MESSAGE_END, STEP_FINISHED, RUN_FINISHED
    expect(received[0]).toMatchObject({
      type: 'RUN_STARTED',
    })
    expect(received[1]).toMatchObject({ type: 'STEP_STARTED' })
    expect(received[2]).toMatchObject({
      type: 'TEXT_MESSAGE_START',
      role: 'assistant',
    })
    const contentChunks = received.filter(
      (c) => c.type === 'TEXT_MESSAGE_CONTENT',
    )
    expect(contentChunks).toHaveLength(2)
    expect(contentChunks[0]).toMatchObject({
      type: 'TEXT_MESSAGE_CONTENT',
      delta: 'Partly ',
    })
    expect(contentChunks[1]).toMatchObject({
      type: 'TEXT_MESSAGE_CONTENT',
      delta: 'cloudy',
    })
    expect(received.find((c) => c.type === 'TEXT_MESSAGE_END')).toMatchObject({
      type: 'TEXT_MESSAGE_END',
    })
    expect(received.at(-1)).toMatchObject({
      type: 'RUN_FINISHED',
    })
  })

  it('emits exactly one TOOL_CALL_START/TOOL_CALL_END per tool call when the final chunk carries both functionCall parts and finishReason UNEXPECTED_TOOL_CALL', async () => {
    // The per-part loop already registers and emits events for functionCall
    // parts on every chunk, including the final one. The UNEXPECTED_TOOL_CALL
    // finish handling must not re-emit for those same parts.
    const streamChunks = [
      {
        candidates: [
          {
            content: {
              parts: [
                {
                  functionCall: {
                    id: 'call_1',
                    name: 'lookup_weather',
                    args: { location: 'Berlin' },
                  },
                },
                {
                  functionCall: {
                    name: 'lookup_weather',
                    args: { location: 'Madrid' },
                  },
                },
              ],
            },
            finishReason: 'UNEXPECTED_TOOL_CALL',
          },
        ],
        usageMetadata: {
          promptTokenCount: 4,
          candidatesTokenCount: 2,
          totalTokenCount: 6,
        },
      },
    ]

    mocks.generateContentStreamSpy.mockResolvedValue(createStream(streamChunks))

    const adapter = createTextAdapter()
    const received: AdapterYieldChunk[] = []
    for await (const chunk of chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'What is the weather?' }],
      tools: [weatherTool],
    })) {
      received.push(chunk)
    }

    const starts = received.filter((c) => c.type === 'TOOL_CALL_START')
    const ends = received.filter((c) => c.type === 'TOOL_CALL_END')

    // Two tool calls in the chunk: exactly one START and one END for each.
    expect(starts).toHaveLength(2)
    expect(ends).toHaveLength(2)

    const startIds = starts.map((c) =>
      c.type === 'TOOL_CALL_START' ? c.toolCallId : '',
    )
    const endIds = ends.map((c) =>
      c.type === 'TOOL_CALL_END' ? c.toolCallId : '',
    )
    expect(new Set(startIds).size).toBe(2)
    expect(startIds).toContain('call_1')
    expect(endIds.sort()).toEqual(startIds.sort())
  })

  it.each([
    { args: { count: 2 }, raw: '{"count":2}', input: { count: 2 } },
    { args: '{"n": 1.50}', raw: '{"n": 1.50}', input: { n: 1.5 } },
  ])(
    'sends the raw function arguments $raw on TOOL_CALL_END',
    async ({ args, raw, input }) => {
      mocks.generateContentStreamSpy.mockResolvedValue(
        createStream([
          {
            candidates: [
              {
                content: {
                  parts: [
                    { functionCall: { id: 'call_raw', name: 'inspect', args } },
                  ],
                },
                finishReason: 'STOP',
              },
            ],
          },
        ]),
      )

      const chunks: Array<AdapterYieldChunk> = []
      for await (const chunk of createTextAdapter().chatStream({
        threadId: 'thread-1',
        model: 'gemini-2.5-pro',
        logger: testLogger,
        messages: [{ role: 'user', content: 'Go' }],
      })) {
        chunks.push(chunk)
      }

      expect(chunks.find((c) => c.type === 'TOOL_CALL_END')).toMatchObject({
        args: raw,
        input,
      })
    },
  )

  it('sends malformed function arguments raw on TOOL_CALL_END with no input', async () => {
    mocks.generateContentStreamSpy.mockResolvedValue(
      createStream([
        {
          candidates: [
            {
              content: {
                parts: [
                  {
                    functionCall: {
                      id: 'call_bad',
                      name: 'inspect',
                      args: '{"a":',
                    },
                  },
                ],
              },
              finishReason: 'STOP',
            },
          ],
        },
      ]),
    )

    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of createTextAdapter().chatStream({
      threadId: 'thread-1',
      model: 'gemini-2.5-pro',
      logger: testLogger,
      messages: [{ role: 'user', content: 'Go' }],
    })) {
      chunks.push(chunk)
    }

    const end = chunks.find((c) => c.type === 'TOOL_CALL_END')
    expect(end).toMatchObject({ args: '{"a":' })
    expect(end).not.toHaveProperty('input')
  })

  it('ends a malformed Gemini computer call without aborting the stream', async () => {
    mocks.generateContentStreamSpy.mockResolvedValue(
      createStream([
        {
          candidates: [
            {
              content: {
                parts: [
                  {
                    functionCall: {
                      id: 'call_bad',
                      name: 'click',
                      args: '{"a":',
                    },
                  },
                ],
              },
              finishReason: 'STOP',
            },
          ],
        },
      ]),
    )

    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of createTextAdapter().chatStream({
      threadId: 'thread-1',
      model: 'gemini-2.5-pro',
      logger: testLogger,
      messages: [{ role: 'user', content: 'Go' }],
      tools: [computerTool],
    })) {
      chunks.push(chunk)
    }

    expect(chunks.find((chunk) => chunk.type === 'RUN_ERROR')).toBeUndefined()
    const end = chunks.find((chunk) => chunk.type === 'TOOL_CALL_END')
    expect(end).toMatchObject({ toolCallName: 'computer', args: '{"a":' })
    expect(end).not.toHaveProperty('input')
  })

  it('closes a blocked Gemini computer call with a tool error', async () => {
    mocks.generateContentStreamSpy.mockResolvedValue(
      createStream([
        {
          candidates: [
            {
              content: {
                parts: [
                  {
                    functionCall: {
                      id: 'call_block',
                      name: 'click',
                      args: { safety_decision: { decision: 'blocked' } },
                    },
                  },
                ],
              },
              finishReason: 'STOP',
            },
          ],
        },
      ]),
    )

    const chunks: Array<AdapterYieldChunk> = []
    for await (const chunk of createTextAdapter().chatStream({
      threadId: 'thread-1',
      model: 'gemini-2.5-pro',
      logger: testLogger,
      messages: [{ role: 'user', content: 'Go' }],
      tools: [computerTool],
    })) {
      chunks.push(chunk)
    }

    expect(chunks.find((chunk) => chunk.type === 'RUN_ERROR')).toBeUndefined()
    const ends = chunks.filter((chunk) => chunk.type === 'TOOL_CALL_END')
    expect(ends).toHaveLength(1)
    expect(ends[0]).toMatchObject({
      toolCallName: 'computer',
      state: 'output-error',
      result: JSON.stringify({
        error: 'Gemini blocked this computer action. No action was taken.',
      }),
    })
  })

  it('emits grounded web search sources and omits the provider call on the next turn', async () => {
    const groundingMetadata = {
      webSearchQueries: ['latest release'],
      groundingChunks: [
        {
          web: {
            uri: 'https://example.com/release',
            title: 'Example release notes',
          },
        },
      ],
    }

    mocks.generateContentStreamSpy.mockResolvedValueOnce(
      createStream([
        {
          candidates: [
            {
              content: { parts: [{ text: 'Grounded' }] },
              groundingMetadata,
              finishReason: 'STOP',
            },
          ],
          usageMetadata: { totalTokenCount: 2 },
        },
      ]),
    )

    const adapter = createTextAdapter()
    const received: AdapterYieldChunk[] = []
    for await (const chunk of chat({
      threadId: 'thread-1',
      adapter,
      tools: [googleSearchTool()],
      messages: [{ role: 'user', content: 'Find the latest release.' }],
    })) {
      received.push(chunk)
    }

    const providerStart = received.find(
      (chunk) => chunk.type === 'TOOL_CALL_START',
    )
    expect(providerStart).toMatchObject({
      toolCallName: 'google_search',
      metadata: {
        providerExecuted: true,
        sources: [
          {
            url: 'https://example.com/release',
            title: 'Example release notes',
          },
        ],
        gemini: { groundingMetadata },
      },
    })
    if (providerStart?.type !== 'TOOL_CALL_START') {
      throw new Error('expected provider web search TOOL_CALL_START')
    }

    mocks.generateContentStreamSpy.mockResolvedValueOnce(
      createStream([
        {
          candidates: [
            {
              content: { parts: [{ text: 'Follow-up' }] },
              finishReason: 'STOP',
            },
          ],
          usageMetadata: { totalTokenCount: 2 },
        },
      ]),
    )

    for await (const _ of adapter.chatStream({
      model: 'gemini-2.5-pro',
      messages: [
        { role: 'user', content: 'Find the latest release.' },
        {
          role: 'assistant',
          content: 'Grounded',
          toolCalls: [
            {
              id: providerStart.toolCallId,
              type: 'function',
              function: { name: 'google_search', arguments: '{}' },
              metadata: providerStart.metadata,
            },
          ],
        },
        { role: 'user', content: 'What did you find?' },
      ],
      logger: resolveDebugOption(false),
    } as any)) {
      // consume
    }

    const [followUpPayload] = mocks.generateContentStreamSpy.mock.calls[1]!
    const modelTurn = followUpPayload.contents.find(
      (content: any) => content.role === 'model',
    )
    expect(modelTurn).toBeDefined()
    expect(modelTurn.parts).not.toContainEqual(
      expect.objectContaining({ functionCall: expect.anything() }),
    )
  })

  it('does not label non-search grounding as Google Search', async () => {
    mocks.generateContentStreamSpy.mockResolvedValueOnce(
      createStream([
        {
          candidates: [
            {
              content: { parts: [{ text: 'Retrieved' }] },
              groundingMetadata: {
                groundingChunks: [
                  { retrievedContext: { uri: 'vertex://context/1' } },
                ],
              },
              finishReason: 'STOP',
            },
          ],
        },
      ]),
    )

    const received: AdapterYieldChunk[] = []
    for await (const chunk of chat({
      threadId: 'thread-1',
      adapter: createTextAdapter(),
      messages: [{ role: 'user', content: 'Use the retrieved context.' }],
      tools: [googleSearchTool()],
    })) {
      received.push(chunk)
    }

    expect(
      received.filter(
        (chunk) =>
          chunk.type === 'TOOL_CALL_START' &&
          chunk.toolCallName === 'google_search',
      ),
    ).toHaveLength(0)
  })

  describe('built-in tools beside function tools', () => {
    const toolCallPart = {
      toolCall: {
        id: 'search_1',
        toolType: 'GOOGLE_SEARCH_WEB',
        args: { queries: ['utah news'] },
      },
      thoughtSignature: 'sig-search',
    }
    const toolResponsePart = {
      toolResponse: {
        id: 'search_1',
        toolType: 'GOOGLE_SEARCH_WEB',
        response: { search_suggestions: '<div></div>' },
      },
      thoughtSignature: 'sig-response',
    }
    const lookupTool: Tool = {
      name: 'lookup_caucus',
      description: 'Look up a caucus location',
      execute: async () => ({ location: 'Library' }),
    }
    const textStream = () =>
      createStream([
        {
          candidates: [
            { content: { parts: [{ text: 'Done' }] }, finishReason: 'STOP' },
          ],
        },
      ])

    it('sets the flag and sends the built-in tool parts back in place', async () => {
      mocks.generateContentStreamSpy
        .mockResolvedValueOnce(
          createStream([
            {
              candidates: [
                {
                  content: {
                    parts: [
                      toolCallPart,
                      {
                        functionCall: {
                          id: 'call_1',
                          name: 'lookup_caucus',
                          args: { county: 'Salt Lake' },
                        },
                      },
                      toolResponsePart,
                    ],
                  },
                  finishReason: 'STOP',
                },
              ],
            },
          ]),
        )
        .mockResolvedValueOnce(textStream())

      const received: Array<AdapterYieldChunk> = []
      for await (const chunk of chat({
        threadId: 'thread-1',
        adapter: new GeminiTextAdapter(
          { apiKey: 'test-key' },
          'gemini-3.6-flash',
        ),
        tools: [googleSearchTool(), lookupTool],
        messages: [{ role: 'user', content: 'Search and look up.' }],
      })) {
        received.push(chunk)
      }

      expect(mocks.generateContentStreamSpy).toHaveBeenCalledTimes(2)
      const [firstPayload] = mocks.generateContentStreamSpy.mock.calls[0]!
      expect(firstPayload.config.toolConfig).toEqual({
        includeServerSideToolInvocations: true,
      })
      expect(
        received.find(
          (chunk) =>
            chunk.type === 'TOOL_CALL_START' &&
            chunk.toolCallName === 'google_search',
        ),
      ).toMatchObject({ metadata: { providerExecuted: true } })

      const [secondPayload] = mocks.generateContentStreamSpy.mock.calls[1]!
      const modelTurn = secondPayload.contents.find(
        (content: any) => content.role === 'model',
      )
      expect(modelTurn.parts).toEqual([
        toolCallPart,
        {
          functionCall: {
            id: 'call_1',
            name: 'lookup_caucus',
            args: { county: 'Salt Lake' },
          },
        },
        toolResponsePart,
      ])
    })

    const functionCallPart = (id: string) => ({
      functionCall: { id, name: 'lookup_caucus', args: { county: 'Utah' } },
    })

    it.each([
      {
        label: 'at the start',
        parts: [
          { text: 'Searching first.' },
          toolCallPart,
          toolResponsePart,
          functionCallPart('call_1'),
        ],
      },
      {
        label: 'after a function call',
        parts: [
          functionCallPart('call_1'),
          { text: 'Searching next.' },
          toolCallPart,
          toolResponsePart,
          functionCallPart('call_2'),
        ],
      },
    ])(
      'sends built-in tool parts back after text $label',
      async ({ parts }) => {
        mocks.generateContentStreamSpy
          .mockResolvedValueOnce(
            createStream([
              {
                candidates: [{ content: { parts }, finishReason: 'STOP' }],
              },
            ]),
          )
          .mockResolvedValueOnce(textStream())

        for await (const _ of chat({
          threadId: 'thread-1',
          adapter: new GeminiTextAdapter(
            { apiKey: 'test-key' },
            'gemini-3.6-flash',
          ),
          tools: [googleSearchTool(), lookupTool],
          messages: [{ role: 'user', content: 'Search and look up.' }],
        })) {
          // consume
        }

        const [secondPayload] = mocks.generateContentStreamSpy.mock.calls[1]!
        const modelTurn = secondPayload.contents.find(
          (content: any) => content.role === 'model',
        )
        expect(modelTurn.parts).toEqual(parts)
      },
    )

    it('sends code execution parts back beside a function tool', async () => {
      const codePart = {
        executableCode: { code: 'print(2**40)' },
        thoughtSignature: 'sig-code',
      }
      const resultPart = {
        codeExecutionResult: { output: '1099511627776' },
        thoughtSignature: 'sig-result',
      }
      const callPart = {
        functionCall: {
          id: 'call_1',
          name: 'lookup_caucus',
          args: { county: 'Salt Lake' },
        },
      }
      mocks.generateContentStreamSpy
        .mockResolvedValueOnce(
          createStream([
            {
              candidates: [
                {
                  content: { parts: [codePart, callPart, resultPart] },
                  finishReason: 'STOP',
                },
              ],
            },
          ]),
        )
        .mockResolvedValueOnce(textStream())

      for await (const _ of chat({
        threadId: 'thread-1',
        adapter: new GeminiTextAdapter(
          { apiKey: 'test-key' },
          'gemini-3.6-flash',
        ),
        tools: [codeExecutionTool(), lookupTool],
        messages: [{ role: 'user', content: 'Compute and look up.' }],
      })) {
        // consume
      }

      const [secondPayload] = mocks.generateContentStreamSpy.mock.calls[1]!
      const modelTurn = secondPayload.contents.find(
        (content: any) => content.role === 'model',
      )
      expect(modelTurn.parts).toEqual([codePart, callPart, resultPart])
    })

    it('emits no provider call for a code run without function tools', async () => {
      mocks.generateContentStreamSpy.mockResolvedValueOnce(
        createStream([
          {
            candidates: [
              {
                content: {
                  parts: [
                    { executableCode: { code: 'print(2**40)' } },
                    { codeExecutionResult: { output: '1099511627776' } },
                    { text: '1099511627776' },
                  ],
                },
                finishReason: 'STOP',
              },
            ],
          },
        ]),
      )

      const received: Array<AdapterYieldChunk> = []
      for await (const chunk of chat({
        threadId: 'thread-1',
        adapter: new GeminiTextAdapter(
          { apiKey: 'test-key' },
          'gemini-3.6-flash',
        ),
        tools: [codeExecutionTool()],
        messages: [{ role: 'user', content: 'Compute 2**40.' }],
      })) {
        received.push(chunk)
      }

      expect(
        received.filter((chunk) => chunk.type === 'TOOL_CALL_START'),
      ).toHaveLength(0)
    })

    it('does not set the flag on Vertex AI, where the SDK rejects it', async () => {
      mocks.generateContentStreamSpy.mockResolvedValueOnce(textStream())

      for await (const _ of chat({
        threadId: 'thread-1',
        adapter: new GeminiTextAdapter(
          { vertexai: true, project: 'p', location: 'us-central1' },
          'gemini-3.6-flash',
        ),
        tools: [googleSearchTool(), lookupTool],
        messages: [{ role: 'user', content: 'Search and look up.' }],
      })) {
        // consume
      }

      const [payload] = mocks.generateContentStreamSpy.mock.calls[0]!
      expect(payload.config.toolConfig).toBeUndefined()
    })

    it('throws on Vertex AI when the next step must send toolCall parts', async () => {
      mocks.generateContentStreamSpy.mockResolvedValueOnce(
        createStream([
          {
            candidates: [
              {
                content: {
                  parts: [
                    toolCallPart,
                    {
                      functionCall: {
                        id: 'call_1',
                        name: 'lookup_caucus',
                        args: { county: 'Salt Lake' },
                      },
                    },
                    toolResponsePart,
                  ],
                },
                finishReason: 'STOP',
              },
            ],
          },
        ]),
      )

      await expect(async () => {
        for await (const _ of chat({
          threadId: 'thread-1',
          adapter: new GeminiTextAdapter(
            { vertexai: true, project: 'p', location: 'us-central1' },
            'gemini-3.6-flash',
          ),
          tools: [googleSearchTool(), lookupTool],
          messages: [{ role: 'user', content: 'Search and look up.' }],
        })) {
          // consume
        }
      }).rejects.toThrow(/toolCall or toolResponse/)
      expect(mocks.generateContentStreamSpy).toHaveBeenCalledTimes(1)
    })

    it('sends code execution parts back on Vertex AI', async () => {
      const codePart = { executableCode: { code: 'print(1)' } }
      const resultPart = { codeExecutionResult: { output: '1' } }
      const callPart = {
        functionCall: {
          id: 'call_1',
          name: 'lookup_caucus',
          args: { county: 'Salt Lake' },
        },
      }
      mocks.generateContentStreamSpy
        .mockResolvedValueOnce(
          createStream([
            {
              candidates: [
                {
                  content: { parts: [codePart, callPart, resultPart] },
                  finishReason: 'STOP',
                },
              ],
            },
          ]),
        )
        .mockResolvedValueOnce(textStream())

      for await (const _ of chat({
        threadId: 'thread-1',
        adapter: new GeminiTextAdapter(
          { vertexai: true, project: 'p', location: 'us-central1' },
          'gemini-3.6-flash',
        ),
        tools: [codeExecutionTool(), lookupTool],
        messages: [{ role: 'user', content: 'Compute and look up.' }],
      })) {
        // consume
      }

      const [secondPayload] = mocks.generateContentStreamSpy.mock.calls[1]!
      const modelTurn = secondPayload.contents.find(
        (content: any) => content.role === 'model',
      )
      expect(modelTurn.parts).toEqual([codePart, callPart, resultPart])
      expect(secondPayload.config.toolConfig).toBeUndefined()
    })
  })

  it('closes the text message when a tool call follows it', async () => {
    mocks.generateContentStreamSpy.mockResolvedValue(
      createStream([
        { candidates: [{ content: { parts: [{ text: 'Let me check.' }] } }] },
        {
          candidates: [
            {
              content: {
                parts: [{ functionCall: { name: 'lookup_weather', args: {} } }],
              },
              finishReason: 'STOP',
            },
          ],
        },
      ]),
    )

    const chunks = await collectChunks(
      createTextAdapter().chatStream({
        threadId: 'thread-1',
        model: 'gemini-2.5-pro',
        messages: [{ role: 'user', content: 'What is the weather?' }],
        tools: [weatherTool],
        logger: testLogger,
      }),
    )

    expect(chunks.map((c) => c.type)).toEqual([
      EventType.RUN_STARTED,
      EventType.TEXT_MESSAGE_START,
      EventType.TEXT_MESSAGE_CONTENT,
      EventType.TOOL_CALL_START,
      EventType.TOOL_CALL_ARGS,
      EventType.TOOL_CALL_END,
      EventType.TEXT_MESSAGE_END,
      EventType.RUN_FINISHED,
    ])
  })

  it('emits parentMessageId on tool-first tool calls matching the assistant message id', async () => {
    // A functionCall part arrives before any text. parentMessageId must bind the
    // tool call to the same assistant message id the eventual TEXT_MESSAGE_START
    // uses so the message id stays stable mid-stream (#477).
    const streamChunks = [
      {
        candidates: [
          {
            content: {
              parts: [
                {
                  functionCall: {
                    name: 'lookup_weather',
                    args: { location: 'Berlin' },
                  },
                },
              ],
            },
          },
        ],
      },
      {
        candidates: [
          {
            content: { parts: [{ text: 'It is sunny.' }] },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: {
          promptTokenCount: 4,
          candidatesTokenCount: 7,
          totalTokenCount: 11,
        },
      },
    ]

    mocks.generateContentStreamSpy.mockResolvedValue(createStream(streamChunks))

    const adapter = createTextAdapter()
    const received: AdapterYieldChunk[] = []
    for await (const chunk of chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'What is the weather in Berlin?' }],
      tools: [weatherTool],
    })) {
      received.push(chunk)
    }

    const textStart = received.find((c) => c.type === 'TEXT_MESSAGE_START')
    const toolStart = received.find((c) => c.type === 'TOOL_CALL_START')

    expect(textStart?.type).toBe('TEXT_MESSAGE_START')
    expect(toolStart?.type).toBe('TOOL_CALL_START')
    if (
      textStart?.type === 'TEXT_MESSAGE_START' &&
      toolStart?.type === 'TOOL_CALL_START'
    ) {
      expect(toolStart.parentMessageId).toBe(textStart.messageId)
    }
  })

  it('merges consecutive user messages when tool results precede a follow-up user message', async () => {
    const streamChunks = [
      {
        candidates: [
          {
            content: {
              parts: [{ text: 'Here is a recommendation' }],
            },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: {
          promptTokenCount: 10,
          candidatesTokenCount: 5,
          totalTokenCount: 15,
        },
      },
    ]

    mocks.generateContentStreamSpy.mockResolvedValue(createStream(streamChunks))

    const adapter = createTextAdapter()

    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      messages: [
        { role: 'user', content: 'What is the weather in Berlin?' },
        {
          role: 'assistant',
          content: 'Let me check.',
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
        { role: 'user', content: 'What about Paris?' },
      ],
      tools: [weatherTool],
    })) {
      /* consume */
    }

    expect(mocks.generateContentStreamSpy).toHaveBeenCalledTimes(1)
    const [payload] = mocks.generateContentStreamSpy.mock.calls[0]!

    // Tool result (user) and follow-up user message should be merged
    const roles = payload.contents.map((m: any) => m.role)
    for (let i = 1; i < roles.length; i++) {
      expect(roles[i]).not.toBe(roles[i - 1])
    }

    // Should have 3 messages: user, model, user (merged tool result + follow-up)
    expect(payload.contents).toHaveLength(3)
    expect(payload.contents[0].role).toBe('user')
    expect(payload.contents[1].role).toBe('model')
    expect(payload.contents[2].role).toBe('user')

    // Last user message should contain functionResponse (no redundant text part
    // for the tool result) and the follow-up user text
    const lastParts = payload.contents[2].parts
    const hasFunctionResponse = lastParts.some((p: any) => p.functionResponse)
    const hasFollowUp = lastParts.some(
      (p: any) => p.text === 'What about Paris?',
    )
    const hasToolResultText = lastParts.some(
      (p: any) => p.text === '{"temp":72}',
    )
    expect(hasFunctionResponse).toBe(true)
    expect(hasFollowUp).toBe(true)
    expect(hasToolResultText).toBe(false)
  })

  it('handles full multi-turn with duplicate tool results and empty model message', async () => {
    const streamChunks = [
      {
        candidates: [
          {
            content: {
              parts: [{ text: 'Electric guitars available' }],
            },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: {
          promptTokenCount: 20,
          candidatesTokenCount: 5,
          totalTokenCount: 25,
        },
      },
    ]

    mocks.generateContentStreamSpy.mockResolvedValue(createStream(streamChunks))

    const adapter = createTextAdapter()

    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      messages: [
        { role: 'user', content: "what's a good acoustic guitar?" },
        {
          role: 'assistant',
          content: null,
          toolCalls: [
            {
              id: 'call_guitars',
              type: 'function',
              function: { name: 'getGuitars', arguments: '' },
            },
            {
              id: 'call_recommend',
              type: 'function',
              function: {
                name: 'recommendGuitar',
                arguments: '{"id":7}',
              },
            },
          ],
        },
        {
          role: 'tool',
          toolCallId: 'call_guitars',
          content: '[{"id":7,"name":"Guitar"}]',
        },
        {
          role: 'tool',
          toolCallId: 'call_recommend',
          content: '{"id":7}',
        },
        // Duplicate tool result (from client tool output)
        {
          role: 'tool',
          toolCallId: 'call_recommend',
          content: '{"id":7}',
        },
        // Empty assistant from client tool round-trip
        { role: 'assistant', content: null },
        // Follow-up
        { role: 'user', content: "what's a good electric guitar?" },
      ],
      tools: [weatherTool],
    })) {
      /* consume */
    }

    expect(mocks.generateContentStreamSpy).toHaveBeenCalledTimes(1)
    const [payload] = mocks.generateContentStreamSpy.mock.calls[0]!

    // No consecutive same-role messages
    const roles = payload.contents.map((m: any) => m.role)
    for (let i = 1; i < roles.length; i++) {
      expect(roles[i]).not.toBe(roles[i - 1])
    }

    // Should be 3 messages: user, model, user
    expect(payload.contents).toHaveLength(3)

    // Last user should have deduplicated functionResponses + follow-up text
    // (no redundant text parts for tool results)
    const lastParts = payload.contents[2].parts
    const functionResponses = lastParts.filter((p: any) => p.functionResponse)
    // 2 unique tool call IDs, not 3 (duplicate removed)
    expect(functionResponses).toHaveLength(2)

    const textParts = lastParts.filter((p: any) => p.text)
    // Only the follow-up user message text, no tool result text parts
    expect(textParts).toHaveLength(1)
    expect(textParts[0].text).toBe("what's a good electric guitar?")
  })

  it('preserves both functionResponse parts when two parallel calls hit the same tool', async () => {
    const streamChunks = [
      {
        candidates: [
          {
            content: {
              parts: [{ text: '50 USD and 30 EUR logged' }],
            },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: {
          promptTokenCount: 10,
          candidatesTokenCount: 5,
          totalTokenCount: 15,
        },
      },
    ]

    mocks.generateContentStreamSpy.mockResolvedValue(createStream(streamChunks))

    const adapter = createTextAdapter()

    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      messages: [
        { role: 'user', content: 'log 50 USD and 30 EUR' },
        {
          role: 'assistant',
          content: null,
          toolCalls: [
            {
              id: 'call_1',
              type: 'function',
              function: {
                name: 'lookupCurrency',
                arguments: '{"query":"USD"}',
              },
            },
            {
              id: 'call_2',
              type: 'function',
              function: {
                name: 'lookupCurrency',
                arguments: '{"query":"EUR"}',
              },
            },
          ],
        },
        { role: 'tool', toolCallId: 'call_1', content: '{"rate":1}' },
        { role: 'tool', toolCallId: 'call_2', content: '{"rate":0.9}' },
      ],
      tools: [weatherTool],
    })) {
      /* consume */
    }

    const [payload] = mocks.generateContentStreamSpy.mock.calls[0]!
    const lastMsg = payload.contents[payload.contents.length - 1]
    const functionResponses = lastMsg.parts.filter(
      (p: any) => p.functionResponse,
    )

    // Two parallel calls to the SAME tool ("lookupCurrency" twice) share a
    // `name` but have distinct `id`s. Deduping by name (the old behavior)
    // dropped one response, leaving Gemini with fewer response parts than
    // call parts and a 400 on the next request.
    expect(functionResponses).toHaveLength(2)
    expect(
      functionResponses.map((p: any) => p.functionResponse.id).sort(),
    ).toEqual(['call_1', 'call_2'])
  })

  it('reads Part-level thoughtSignature from Gemini 3.x streaming response', async () => {
    const thoughtSig = 'base64-encoded-thought-signature-xyz'

    // Gemini 3.x emits thoughtSignature at the Part level, as a sibling of
    // functionCall (per @google/genai Part type), not nested inside functionCall.
    const firstStream = [
      {
        candidates: [
          {
            content: {
              parts: [
                {
                  thoughtSignature: thoughtSig,
                  functionCall: {
                    id: 'fc_001',
                    name: 'sum_tool',
                    args: { numbers: [1, 2, 5] },
                  },
                },
              ],
            },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: {
          promptTokenCount: 10,
          candidatesTokenCount: 5,
          totalTokenCount: 15,
        },
      },
    ]

    const secondStream = [
      {
        candidates: [
          {
            content: { parts: [{ text: 'The sum is 8.' }] },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: {
          promptTokenCount: 20,
          candidatesTokenCount: 5,
          totalTokenCount: 25,
        },
      },
    ]

    mocks.generateContentStreamSpy
      .mockResolvedValueOnce(createStream(firstStream))
      .mockResolvedValueOnce(createStream(secondStream))

    const adapter = createTextAdapter()

    const sumTool: Tool = {
      name: 'sum_tool',
      description: 'Sums an array of numbers.',
      execute: async (input: any) => ({
        result: input.numbers.reduce((a: number, b: number) => a + b, 0),
      }),
    }

    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      tools: [sumTool],
      messages: [{ role: 'user', content: 'What is 1 + 2 + 5?' }],
      reasoning: 'low',
    })) {
      /* consume stream */
    }

    expect(mocks.generateContentStreamSpy).toHaveBeenCalledTimes(2)

    // Inspect the second call's payload (the turn that includes history)
    const [secondPayload] = mocks.generateContentStreamSpy.mock.calls[1]!
    const modelTurn = secondPayload.contents.find(
      (c: any) => c.role === 'model',
    )
    expect(modelTurn).toBeDefined()

    const functionCallPart = modelTurn.parts.find((p: any) => p.functionCall)
    expect(functionCallPart).toBeDefined()
    expect(functionCallPart.functionCall.name).toBe('sum_tool')
    // thoughtSignature must be at the Part level, NOT nested in functionCall
    expect(functionCallPart.thoughtSignature).toBe(thoughtSig)
    expect(functionCallPart.functionCall.thoughtSignature).toBeUndefined()
  })

  it('ignores thoughtSignature nested inside functionCall (not part of @google/genai Part type)', async () => {
    // The @google/genai SDK has never typed thoughtSignature on FunctionCall;
    // it only exists on Part. A nested value should be ignored.
    const firstStream = [
      {
        candidates: [
          {
            content: {
              parts: [
                {
                  functionCall: {
                    id: 'fc_nested',
                    name: 'sum_tool',
                    args: { numbers: [3, 4] },
                    thoughtSignature: 'should-be-ignored',
                  },
                },
              ],
            },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: {
          promptTokenCount: 10,
          candidatesTokenCount: 5,
          totalTokenCount: 15,
        },
      },
    ]

    const secondStream = [
      {
        candidates: [
          {
            content: { parts: [{ text: 'The sum is 7.' }] },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: {
          promptTokenCount: 20,
          candidatesTokenCount: 5,
          totalTokenCount: 25,
        },
      },
    ]

    mocks.generateContentStreamSpy
      .mockResolvedValueOnce(createStream(firstStream))
      .mockResolvedValueOnce(createStream(secondStream))

    const adapter = createTextAdapter()

    const sumTool: Tool = {
      name: 'sum_tool',
      description: 'Sums an array of numbers.',
      execute: async (input: any) => ({
        result: input.numbers.reduce((a: number, b: number) => a + b, 0),
      }),
    }

    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      tools: [sumTool],
      messages: [{ role: 'user', content: 'What is 3 + 4?' }],
    })) {
      /* consume stream */
    }

    expect(mocks.generateContentStreamSpy).toHaveBeenCalledTimes(2)

    const [secondPayload] = mocks.generateContentStreamSpy.mock.calls[1]!
    const modelTurn = secondPayload.contents.find(
      (c: any) => c.role === 'model',
    )
    expect(modelTurn).toBeDefined()

    const functionCallPart = modelTurn.parts.find((p: any) => p.functionCall)
    expect(functionCallPart).toBeDefined()
    // No thoughtSignature should be emitted since none was at Part level
    expect(functionCallPart.thoughtSignature).toBeUndefined()
    expect(functionCallPart.functionCall.thoughtSignature).toBeUndefined()
  })

  it('uses function name (not toolCallId) in functionResponse and preserves the call id', async () => {
    // First stream: model returns a function call with an explicit id
    const firstStream = [
      {
        candidates: [
          {
            content: {
              parts: [
                {
                  functionCall: {
                    id: 'fc_001',
                    name: 'lookup_weather',
                    args: { location: 'Madrid' },
                  },
                },
              ],
            },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: {
          promptTokenCount: 5,
          candidatesTokenCount: 3,
          totalTokenCount: 8,
        },
      },
    ]

    const secondStream = [
      {
        candidates: [
          {
            content: { parts: [{ text: 'Sunny in Madrid!' }] },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: {
          promptTokenCount: 15,
          candidatesTokenCount: 4,
          totalTokenCount: 19,
        },
      },
    ]

    mocks.generateContentStreamSpy
      .mockResolvedValueOnce(createStream(firstStream))
      .mockResolvedValueOnce(createStream(secondStream))

    const adapter = createTextAdapter()

    const executableWeatherTool: Tool = {
      name: 'lookup_weather',
      description: 'Return the weather for a location',
      execute: async () => ({ temp: 28, condition: 'sunny' }),
    }

    for await (const _ of chat({
      threadId: 'thread-1',
      adapter,
      tools: [executableWeatherTool],
      messages: [{ role: 'user', content: 'How is the weather in Madrid?' }],
    })) {
      /* consume stream */
    }

    expect(mocks.generateContentStreamSpy).toHaveBeenCalledTimes(2)

    const [secondPayload] = mocks.generateContentStreamSpy.mock.calls[1]!
    const userTurn = secondPayload.contents.find((c: any) =>
      c.parts?.some((p: any) => p.functionResponse),
    )
    expect(userTurn).toBeDefined()

    const funcResponsePart = userTurn.parts.find((p: any) => p.functionResponse)
    expect(funcResponsePart).toBeDefined()
    // name must be the actual function name, not a generated ID
    expect(funcResponsePart.functionResponse.name).toBe('lookup_weather')
    // id must be the original function call id from the model
    expect(funcResponsePart.functionResponse.id).toBe('fc_001')
  })

  it('native combined mode (#605): wires outputSchema into responseSchema alongside tools on Gemini 3.x', async () => {
    const finalJson = JSON.stringify({ city: 'Madrid', temp: 24 })
    mocks.generateContentStreamSpy.mockResolvedValue(
      createStream([
        {
          candidates: [
            {
              content: { parts: [{ text: finalJson }] },
              finishReason: 'STOP',
            },
          ],
          usageMetadata: { totalTokenCount: 5 },
        },
      ]),
    )

    const adapter = new GeminiTextAdapter(
      { apiKey: 'test-key' },
      'gemini-3.1-pro-preview',
    )
    expect(adapter.supportsCombinedToolsAndSchema()).toBe(true)

    const ForecastSchema = z.object({
      city: z.string(),
      temp: z.number(),
    })

    const result = await chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'forecast Madrid' }],
      tools: [weatherTool],
      outputSchema: ForecastSchema,
    })

    expect(result).toEqual({ city: 'Madrid', temp: 24 })

    expect(mocks.generateContentStreamSpy).toHaveBeenCalledTimes(1)
    const [payload] = mocks.generateContentStreamSpy.mock.calls[0]!
    expect(payload.model).toBe('gemini-3.1-pro-preview')
    expect(payload.config).toMatchObject({
      responseMimeType: 'application/json',
      responseSchema: expect.objectContaining({ type: 'object' }),
    })
    // tools must still be forwarded — native combined mode is specifically
    // about coexistence of tools + schema in one call.
    expect(payload.config.tools?.[0]?.functionDeclarations?.[0]?.name).toBe(
      'lookup_weather',
    )
    // No second generateContent call (the legacy structuredOutput finalization
    // path is skipped).
    expect(mocks.generateContentSpy).not.toHaveBeenCalled()
  })

  it('native combined mode (#605): Gemini 2.x stays on the legacy finalization path', () => {
    const adapter = new GeminiTextAdapter(
      { apiKey: 'test-key' },
      'gemini-2.5-pro',
    )
    expect(adapter.supportsCombinedToolsAndSchema()).toBe(false)
  })

  it('streams structured output natively and completes before RUN_FINISHED', async () => {
    mocks.generateContentStreamSpy.mockResolvedValue(
      createStream(cityStreamChunks),
    )

    const events = await collectChunks(
      createTextAdapter().structuredOutputStream({
        chatOptions: {
          threadId: 'thread-1',
          model: 'gemini-2.5-pro',
          messages: [{ role: 'user', content: 'Return a city' }],
          logger: testLogger,
        },
        outputSchema: cityJsonSchema,
      }),
    )

    const payload = mocks.generateContentStreamSpy.mock.calls[0]![0]
    expect(payload.config).toMatchObject({
      responseMimeType: 'application/json',
      responseSchema: expect.objectContaining({ type: 'object' }),
    })
    expect(
      events.filter((event) => event.type === 'TEXT_MESSAGE_CONTENT'),
    ).toHaveLength(2)
    const completeIndex = events.findIndex(
      (event) =>
        event.type === EventType.CUSTOM &&
        event.name === 'structured-output.complete',
    )
    const finishedIndex = events.findIndex(
      (event) => event.type === EventType.RUN_FINISHED,
    )
    expect(completeIndex).toBeGreaterThan(-1)
    expect(completeIndex).toBeLessThan(finishedIndex)
    const complete = structuredCompleteEvent(events)
    expect(complete?.type).toBe(EventType.CUSTOM)
    if (complete?.type === EventType.CUSTOM) {
      expect(complete.value).toEqual({
        object: { city: 'Madrid' },
        raw: '{"city":"Madrid"}',
      })
    }
  })

  it('chat({ outputSchema, stream: true }) streams native JSON deltas', async () => {
    mocks.generateContentStreamSpy.mockResolvedValue(
      createStream(cityStreamChunks),
    )

    const events = await collectChunks(
      chat({
        threadId: 'thread-1',
        adapter: createTextAdapter(),
        messages: [{ role: 'user', content: 'Return a city' }],
        outputSchema: z.object({ city: z.string() }),
        stream: true,
      }),
    )

    expect(
      events.filter((event) => event.type === 'TEXT_MESSAGE_CONTENT').length,
    ).toBeGreaterThanOrEqual(2)
    expect(structuredCompleteEvent(events)).toBeDefined()
  })

  it('reports a MAX_TOKENS stop as truncation in structuredOutput', async () => {
    mocks.generateContentSpy.mockResolvedValue({
      candidates: [
        {
          content: { parts: [{ text: '{"city":' }] },
          finishReason: 'MAX_TOKENS',
        },
      ],
    })

    await expect(
      createTextAdapter().structuredOutput({
        chatOptions: {
          threadId: 'thread-1',
          model: 'gemini-2.5-pro',
          messages: [{ role: 'user', content: 'Return a city' }],
          logger: testLogger,
        },
        outputSchema: cityJsonSchema,
      }),
    ).rejects.toThrow(/maximum token limit was reached/)
  })

  it('reports a SAFETY stop as content_filter in structuredOutput', async () => {
    mocks.generateContentSpy.mockResolvedValue({
      candidates: [{ content: { parts: [] }, finishReason: 'SAFETY' }],
    })

    await expect(
      createTextAdapter().structuredOutput({
        chatOptions: {
          threadId: 'thread-1',
          model: 'gemini-2.5-pro',
          messages: [{ role: 'user', content: 'Return a city' }],
          logger: testLogger,
        },
        outputSchema: cityJsonSchema,
      }),
    ).rejects.toThrow(/content filter \(finishReason=SAFETY\)/)
  })

  it('emits content_filter when a filter stops the structured stream', async () => {
    mocks.generateContentStreamSpy.mockResolvedValue(
      createStream([
        {
          candidates: [
            {
              content: { parts: [{ text: '{"city":' }] },
              finishReason: 'SAFETY',
            },
          ],
          usageMetadata: {
            promptTokenCount: 4,
            candidatesTokenCount: 2,
            totalTokenCount: 6,
          },
        },
      ]),
    )

    const events = await collectChunks(
      createTextAdapter().structuredOutputStream({
        chatOptions: {
          threadId: 'thread-1',
          model: 'gemini-2.5-pro',
          messages: [{ role: 'user', content: 'Return a city' }],
          logger: testLogger,
        },
        outputSchema: cityJsonSchema,
      }),
    )

    expect(events.filter((event) => event.type === 'RUN_ERROR')).toEqual([
      expect.objectContaining({
        code: 'content_filter',
        metadata: expect.objectContaining({ providerStopReason: 'SAFETY' }),
        usage: expect.objectContaining({ totalTokens: 6 }),
      }),
    ])
    expect(
      events.filter((event) => event.type === 'RUN_FINISHED'),
    ).toHaveLength(0)
  })

  it('emits empty-response when the structured stream has no text', async () => {
    mocks.generateContentStreamSpy.mockResolvedValue(
      createStream([
        {
          candidates: [{ content: { parts: [] }, finishReason: 'STOP' }],
        },
      ]),
    )

    const events = await collectChunks(
      createTextAdapter().structuredOutputStream({
        chatOptions: {
          threadId: 'thread-1',
          model: 'gemini-2.5-pro',
          messages: [{ role: 'user', content: 'Return a city' }],
          logger: testLogger,
        },
        outputSchema: cityJsonSchema,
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
    mocks.generateContentStreamSpy.mockResolvedValue(
      createStream([
        {
          candidates: [
            {
              content: { parts: [{ text: '{not valid json' }] },
              finishReason: 'STOP',
            },
          ],
        },
      ]),
    )

    const events = await collectChunks(
      createTextAdapter().structuredOutputStream({
        chatOptions: {
          threadId: 'thread-1',
          model: 'gemini-2.5-pro',
          messages: [{ role: 'user', content: 'Return a city' }],
          logger: testLogger,
        },
        outputSchema: cityJsonSchema,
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

  it('emits truncated-stream when Gemini never sends a terminal event', async () => {
    mocks.generateContentStreamSpy.mockResolvedValue(
      createStream([
        {
          candidates: [{ content: { parts: [{ text: '{"city":' }] } }],
        },
      ]),
    )

    const events = await collectChunks(
      createTextAdapter().structuredOutputStream({
        chatOptions: {
          threadId: 'thread-1',
          model: 'gemini-2.5-pro',
          messages: [{ role: 'user', content: 'Return a city' }],
          logger: testLogger,
        },
        outputSchema: cityJsonSchema,
      }),
    )

    const runError = runErrorEvent(events)
    expect(runError?.type).toBe(EventType.RUN_ERROR)
    if (runError?.type === EventType.RUN_ERROR) {
      expect(runError.code).toBe('truncated-stream')
    }
    expect(structuredCompleteEvent(events)).toBeUndefined()
  })

  it('stamps RUN_FINISHED at emit time after structured-output.complete', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(1_000)
      mocks.generateContentStreamSpy.mockResolvedValue(
        createStream(cityStreamChunks),
      )

      const events: Array<AdapterYieldChunk> = []
      for await (const event of createTextAdapter().structuredOutputStream({
        chatOptions: {
          threadId: 'thread-1',
          model: 'gemini-2.5-pro',
          messages: [{ role: 'user', content: 'Return a city' }],
          logger: testLogger,
        },
        outputSchema: cityJsonSchema,
      })) {
        events.push(event)
        vi.advanceTimersByTime(1)
      }

      const completeTs = structuredCompleteEvent(events)?.timestamp
      const finishedTs = events.find(
        (event) => event.type === EventType.RUN_FINISHED,
      )?.timestamp
      if (typeof completeTs !== 'number' || typeof finishedTs !== 'number') {
        throw new Error('complete and finished events must carry timestamps')
      }
      expect(completeTs).toBeLessThanOrEqual(finishedTs)
    } finally {
      vi.useRealTimers()
    }
  })

  it('routes summarize() through the gemini chat-stream path', async () => {
    const summaryText = 'Short and sweet.'
    const streamChunks = [
      {
        candidates: [
          {
            content: { parts: [{ text: summaryText }] },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: {
          promptTokenCount: 10,
          candidatesTokenCount: 5,
          totalTokenCount: 15,
        },
      },
    ]
    mocks.generateContentStreamSpy.mockResolvedValueOnce(
      createStream(streamChunks),
    )

    const adapter = createSummarizeAdapter()
    const result = await summarize({
      threadId: 'thread-1',
      adapter,
      text: 'A very long passage that needs to be shortened',
      maxLength: 123,
      style: 'paragraph',
    })

    expect(mocks.generateContentStreamSpy).toHaveBeenCalledTimes(1)
    const [payload] = mocks.generateContentStreamSpy.mock.calls[0]!
    expect(payload.model).toBe('gemini-2.5-flash')
    expect(payload.config.systemInstruction).toContain(
      'professional summarizer',
    )
    expect(payload.config.systemInstruction).toContain('paragraph format')
    expect(payload.config.systemInstruction).toContain('123 tokens')
    expect(result.summary).toBe(summaryText)
  })
})

describe('Gemini adapter error handling', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it("forwards the provider's structured error body as RUN_ERROR.rawEvent", async () => {
    const providerBody = { error: { code: 429, message: 'quota' } }
    mocks.generateContentStreamSpy.mockRejectedValueOnce(
      Object.assign(new Error('429'), providerBody),
    )

    const adapter = createTextAdapter()
    const chunks: AdapterYieldChunk[] = []
    for await (const chunk of adapter.chatStream({
      threadId: 'thread-1',
      model: 'gemini-2.5-pro',
      messages: [{ role: 'user', content: 'hi' }],
      logger: { request: () => {}, errors: () => {} } as any,
    })) {
      chunks.push(chunk)
    }

    const runError = chunks.find((c) => c.type === 'RUN_ERROR')
    expect(runError).toBeDefined()
    if (runError?.type === 'RUN_ERROR') {
      // toRunErrorRawEvent picks up the `.error` object when present
      expect(runError.rawEvent).toEqual(providerBody.error)
    }
  })

  /** Runs one call that fails with an SDK error. Gives back its RUN_ERROR. */
  function runErrorFor(status: number, message: string) {
    return runErrorWith(
      new ApiError({ message: JSON.stringify({ error: { message } }), status }),
    )
  }

  /** Runs one call that fails with `error`. Gives back its RUN_ERROR. */
  async function runErrorWith(error: unknown) {
    mocks.generateContentStreamSpy.mockRejectedValueOnce(error)
    const chunks: AdapterYieldChunk[] = []
    for await (const chunk of createTextAdapter().chatStream({
      threadId: 'thread-1',
      model: 'gemini-2.5-pro',
      messages: [{ role: 'user', content: 'hi' }],
      logger: { request: () => {}, errors: () => {} } as any,
    })) {
      chunks.push(chunk)
    }
    return chunks.find((c) => c.type === 'RUN_ERROR')
  }

  it('sets the context_overflow code on a context overflow', async () => {
    const message =
      'The input token count exceeds the maximum number of tokens allowed (1048576).'
    const runError = await runErrorFor(400, message)
    expect(runError).toMatchObject({ code: CONTEXT_OVERFLOW_CODE })
    expect(runError?.message).toContain(message)
  })

  it('does not set it on a quota error that talks about tokens', async () => {
    const runError = await runErrorFor(
      429,
      'Quota exceeded for metric: generate_content_paid_tier_input_token_count',
    )
    expect(runError?.type).toBe('RUN_ERROR')
    expect(runError).not.toHaveProperty('code')
  })

  it('does not set it on another bad request', async () => {
    const runError = await runErrorFor(400, 'Invalid JSON payload received.')
    expect(runError).not.toHaveProperty('code')
  })

  it('keeps the HTTP status of a failed request on RUN_ERROR', async () => {
    const runError = await runErrorFor(429, 'Resource has been exhausted')
    expect(runError).toMatchObject({ type: 'RUN_ERROR', status: 429 })
    expect(runError).not.toHaveProperty('errorType')
    expect(runError).not.toHaveProperty('requestId')
  })

  it('leaves status out when the error has none', async () => {
    const runError = await runErrorWith(new Error('offline'))
    expect(runError?.type).toBe('RUN_ERROR')
    expect(runError).not.toHaveProperty('status')
  })
})

describe('Gemini adapter usage on error paths', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const usageMetadata = {
    promptTokenCount: 5,
    candidatesTokenCount: 3,
    totalTokenCount: 8,
  }
  const expectedUsage = { promptTokens: 5, completionTokens: 3, totalTokens: 8 }
  const chatOptions = {
    threadId: 'thread-1',
    model: 'gemini-2.5-pro' as const,
    messages: [{ role: 'user' as const, content: 'hi' }],
    logger: testLogger,
  }

  it('keeps the original error when structuredOutput fails', async () => {
    const error = Object.assign(new Error('Quota exceeded'), { status: 429 })
    mocks.generateContentSpy.mockRejectedValueOnce(error)

    await expect(
      createTextAdapter().structuredOutput({
        chatOptions,
        outputSchema: cityJsonSchema,
      }),
    ).rejects.toBe(error)
  })

  it('keeps a non-Error rejection as the cause', async () => {
    const cause = { reason: 'offline' }
    mocks.generateContentSpy.mockRejectedValueOnce(cause)

    await expect(
      createTextAdapter().structuredOutput({
        chatOptions,
        outputSchema: cityJsonSchema,
      }),
    ).rejects.toMatchObject({ cause })
  })

  it('puts usage on the max_tokens RUN_ERROR and sends no RUN_FINISHED after it', async () => {
    mocks.generateContentStreamSpy.mockResolvedValue(
      createStream([
        {
          candidates: [
            {
              content: { parts: [{ text: 'cut' }] },
              finishReason: 'MAX_TOKENS',
            },
          ],
          usageMetadata,
        },
      ]),
    )

    const chunks = await collectChunks(
      createTextAdapter().chatStream(chatOptions),
    )

    expect(runErrorEvent(chunks)).toMatchObject({
      code: 'max_tokens',
      usage: expectedUsage,
    })
    expect(chunks.some((c) => c.type === EventType.RUN_FINISHED)).toBe(false)
  })

  it.each([
    ['MALFORMED_FUNCTION_CALL', 'malformed_function_call'],
    ['LANGUAGE', 'language'],
  ])(
    'ends a %s finish with a RUN_ERROR instead of RUN_FINISHED stop',
    async (finishReason, code) => {
      mocks.generateContentStreamSpy.mockResolvedValue(
        createStream([{ candidates: [{ finishReason }], usageMetadata }]),
      )

      const chunks = await collectChunks(
        createTextAdapter().chatStream(chatOptions),
      )

      expect(runErrorEvent(chunks)).toMatchObject({
        code,
        metadata: expect.objectContaining({ providerStopReason: finishReason }),
        usage: expectedUsage,
      })
      expect(chunks.some((c) => c.type === EventType.RUN_FINISHED)).toBe(false)
    },
  )

  it('ends a blocked prompt with a RUN_ERROR that carries usage', async () => {
    mocks.generateContentStreamSpy.mockResolvedValue(
      createStream([
        { promptFeedback: { blockReason: 'SAFETY' }, usageMetadata },
      ]),
    )

    const chunks = await collectChunks(
      createTextAdapter().chatStream(chatOptions),
    )

    const runError = runErrorEvent(chunks)
    expect(runError).toMatchObject({ code: 'SAFETY', usage: expectedUsage })
    expect(runError?.type === EventType.RUN_ERROR && runError.message).toMatch(
      /blocked the prompt/,
    )
  })

  it('keeps the usage seen before a mid-stream throw on the RUN_ERROR', async () => {
    mocks.generateContentStreamSpy.mockResolvedValue(
      (async function* () {
        yield {
          candidates: [{ content: { parts: [{ text: 'partial' }] } }],
          usageMetadata,
        }
        throw new Error('socket closed')
      })(),
    )

    const chunks = await collectChunks(
      createTextAdapter().chatStream(chatOptions),
    )

    expect(runErrorEvent(chunks)).toMatchObject({
      message: 'socket closed',
      usage: expectedUsage,
    })
  })

  it('does not report the usage again when the stream throws after RUN_FINISHED', async () => {
    mocks.generateContentStreamSpy.mockResolvedValue(
      (async function* () {
        yield {
          candidates: [
            { content: { parts: [{ text: 'done' }] }, finishReason: 'STOP' },
          ],
          usageMetadata,
        }
        throw new Error('socket closed')
      })(),
    )

    const chunks = await collectChunks(
      createTextAdapter().chatStream(chatOptions),
    )

    const finished = chunks.find((c) => c.type === 'RUN_FINISHED')
    expect(finished).toMatchObject({ usage: expectedUsage })
    expect(runErrorEvent(chunks)).not.toHaveProperty('usage')
  })

  it('reports the last usage seen when the finish chunk has none', async () => {
    mocks.generateContentStreamSpy.mockResolvedValue(
      createStream([
        {
          candidates: [{ content: { parts: [{ text: 'partial' }] } }],
          usageMetadata,
        },
        {
          candidates: [
            { content: { parts: [{ text: ' end' }] }, finishReason: 'STOP' },
          ],
        },
      ]),
    )

    const chunks = await collectChunks(
      createTextAdapter().chatStream(chatOptions),
    )

    expect(chunks.find((c) => c.type === 'RUN_FINISHED')).toMatchObject({
      usage: expectedUsage,
    })
  })

  it('reports the structured stream usage once when the stream throws after MAX_TOKENS', async () => {
    mocks.generateContentStreamSpy.mockResolvedValue(
      (async function* () {
        yield {
          candidates: [
            {
              content: { parts: [{ text: '{"name":' }] },
              finishReason: 'MAX_TOKENS',
            },
          ],
          usageMetadata,
        }
        throw new Error('socket closed')
      })(),
    )

    const events = await collectChunks(
      createTextAdapter().structuredOutputStream({
        chatOptions,
        outputSchema: cityJsonSchema,
      }),
    )

    const withUsage = events.filter(
      (c) => c.type === 'RUN_ERROR' && 'usage' in c && c.usage,
    )
    expect(withUsage).toHaveLength(1)
    expect(withUsage[0]).toMatchObject({ code: 'max_tokens' })
  })

  it('keeps the usage on empty-response and parse-error structured stream errors', async () => {
    for (const [text, code] of [
      ['', 'empty-response'],
      ['{not json', 'parse-error'],
    ] as const) {
      mocks.generateContentStreamSpy.mockResolvedValueOnce(
        createStream([
          {
            candidates: [
              {
                content: { parts: text ? [{ text }] : [] },
                finishReason: 'STOP',
              },
            ],
            usageMetadata,
          },
        ]),
      )
      const events = await collectChunks(
        createTextAdapter().structuredOutputStream({
          chatOptions,
          outputSchema: cityJsonSchema,
        }),
      )
      expect(runErrorEvent(events)).toMatchObject({
        code,
        usage: expectedUsage,
      })
    }
  })

  it('keeps the HTTP status of a failed structured stream request', async () => {
    mocks.generateContentStreamSpy.mockRejectedValueOnce(
      new ApiError({ message: 'Resource has been exhausted', status: 429 }),
    )
    const events = await collectChunks(
      createTextAdapter().structuredOutputStream({
        chatOptions,
        outputSchema: cityJsonSchema,
      }),
    )
    expect(runErrorEvent(events)).toMatchObject({
      code: 'provider-error',
      status: 429,
    })
  })

  it('attaches usage to the errors structuredOutput throws after a response', async () => {
    for (const [text, finishReason] of [
      ['{"city":', 'MAX_TOKENS'],
      ['{not json', 'STOP'],
    ]) {
      mocks.generateContentSpy.mockResolvedValueOnce({
        candidates: [{ content: { parts: [{ text }] }, finishReason }],
        usageMetadata,
      })
      const error = await createTextAdapter()
        .structuredOutput({ chatOptions, outputSchema: cityJsonSchema })
        .catch((e: unknown) => e)
      expect(error).toBeInstanceOf(Error)
      expect(error).toMatchObject({ usage: expectedUsage })
    }
  })
})

describe('Gemini stream that ends without a finishReason', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const usageMetadata = {
    promptTokenCount: 5,
    candidatesTokenCount: 3,
    totalTokenCount: 8,
  }
  const chatOptions = {
    threadId: 'thread-1',
    model: 'gemini-2.5-pro' as const,
    messages: [{ role: 'user' as const, content: 'hi' }],
    logger: testLogger,
  }
  const cutStream = (parts: Array<Record<string, unknown>>) =>
    createStream([{ candidates: [{ content: { parts } }], usageMetadata }])

  it('closes the text, then ends the run with a truncated-stream RUN_ERROR', async () => {
    mocks.generateContentStreamSpy.mockResolvedValue(
      cutStream([{ text: 'Hel' }]),
    )

    const chunks = await collectChunks(
      createTextAdapter().chatStream(chatOptions),
    )

    expect(chunks.map((c) => c.type)).toEqual([
      EventType.RUN_STARTED,
      EventType.TEXT_MESSAGE_START,
      EventType.TEXT_MESSAGE_CONTENT,
      EventType.TEXT_MESSAGE_END,
      EventType.RUN_ERROR,
    ])
    expect(chunks.at(-1)).toMatchObject({
      code: 'truncated-stream',
      usage: { promptTokens: 5, completionTokens: 3, totalTokens: 8 },
    })
  })

  it('ends started tool calls and reasoning once, before the RUN_ERROR', async () => {
    mocks.generateContentStreamSpy.mockResolvedValue(
      cutStream([
        { text: 'thinking', thought: true },
        { functionCall: { id: 'call-1', name: 'lookup', args: { q: 'x' } } },
      ]),
    )

    const chunks = await collectChunks(
      createTextAdapter().chatStream(chatOptions),
    )

    expect(chunks.map((c) => c.type)).toEqual([
      EventType.RUN_STARTED,
      EventType.REASONING_START,
      EventType.REASONING_MESSAGE_START,
      EventType.REASONING_MESSAGE_CONTENT,
      EventType.TOOL_CALL_START,
      EventType.TOOL_CALL_ARGS,
      EventType.TOOL_CALL_END,
      EventType.REASONING_MESSAGE_END,
      EventType.REASONING_END,
      EventType.RUN_ERROR,
    ])
  })

  it('calls onError, not onFinish, through chat()', async () => {
    mocks.generateContentStreamSpy.mockResolvedValue(
      cutStream([{ text: 'Hel' }]),
    )
    const calls = { finish: 0, error: 0 }

    for await (const _ of chat({
      threadId: 'thread-1',
      adapter: createTextAdapter(),
      messages: [{ role: 'user', content: 'hi' }],
      middleware: [
        {
          name: 'observe',
          onFinish: () => void calls.finish++,
          onError: () => void calls.error++,
        },
      ],
    })) {
      /* consume stream */
    }

    expect(calls).toEqual({ finish: 0, error: 1 })
  })

  it('does not report an aborted request as truncated', async () => {
    mocks.generateContentStreamSpy.mockResolvedValue(
      cutStream([{ text: 'Hel' }]),
    )
    const abortController = new AbortController()
    abortController.abort()

    const chunks = await collectChunks(
      createTextAdapter().chatStream({
        ...chatOptions,
        request: { signal: abortController.signal },
      }),
    )

    expect(runErrorEvent(chunks)).toBeUndefined()
  })
})

describe('Gemini mid-stream whitespace preservation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const chatOptions = {
    threadId: 'thread-1',
    model: 'gemini-2.5-pro' as const,
    messages: [{ role: 'user' as const, content: 'hi' }],
    logger: testLogger,
  }

  it('preserves whitespace-only text chunks in chatStream after text has started', async () => {
    mocks.generateContentStreamSpy.mockResolvedValue(
      createStream([
        { candidates: [{ content: { parts: [{ text: 'Hello' }] } }] },
        { candidates: [{ content: { parts: [{ text: '\n\n' }] } }] },
        { candidates: [{ content: { parts: [{ text: 'World' }] } }] },
        { candidates: [{ content: { parts: [{ text: ' ' }] } }] },
        { candidates: [{ content: { parts: [{ text: '!' }] } }] },
        {
          candidates: [
            { content: { parts: [{ text: '\n' }] }, finishReason: 'STOP' },
          ],
        },
      ]),
    )

    const chunks = await collectChunks(
      createTextAdapter().chatStream(chatOptions),
    )

    const textStarts = chunks.filter(
      (c) => c.type === EventType.TEXT_MESSAGE_START,
    )
    const contentChunks = chunks.filter(
      (c) => c.type === EventType.TEXT_MESSAGE_CONTENT,
    )

    expect(textStarts).toHaveLength(1)
    expect(contentChunks.map((c) => c.delta)).toEqual([
      'Hello',
      '\n\n',
      'World',
      ' ',
      '!',
      '\n',
    ])
    expect(contentChunks.at(-1)?.content).toBe('Hello\n\nWorld !\n')
  })

  it('preserves whitespace-only JSON string tokens in structuredOutputStream', async () => {
    mocks.generateContentStreamSpy.mockResolvedValue(
      createStream([
        { candidates: [{ content: { parts: [{ text: '{"city":"New' }] } }] },
        { candidates: [{ content: { parts: [{ text: ' ' }] } }] },
        {
          candidates: [
            {
              content: { parts: [{ text: 'York"}' }] },
              finishReason: 'STOP',
            },
          ],
        },
      ]),
    )

    const events = await collectChunks(
      createTextAdapter().structuredOutputStream({
        chatOptions,
        outputSchema: cityJsonSchema,
      }),
    )

    const complete = events.find(
      (c) =>
        c.type === EventType.CUSTOM && c.name === 'structured-output.complete',
    )
    expect(complete).toMatchObject({
      value: { object: { city: 'New York' }, raw: '{"city":"New York"}' },
    })
  })

  it('still skips leading whitespace-only and empty text parts while preserving thought parts', async () => {
    mocks.generateContentStreamSpy.mockResolvedValue(
      createStream([
        {
          candidates: [
            { content: { parts: [{ text: 'Thinking', thought: true }] } },
          ],
        },
        { candidates: [{ content: { parts: [{ text: '\n' }] } }] },
        { candidates: [{ content: { parts: [{ text: '' }] } }] },
        { candidates: [{ content: { parts: [{ text: 'Hi' }] } }] },
        { candidates: [{ content: { parts: [{ text: '' }] } }] },
        { candidates: [{ content: { parts: [{ text: '\t' }] } }] },
        {
          candidates: [
            { content: { parts: [{ text: 'there' }] }, finishReason: 'STOP' },
          ],
        },
      ]),
    )

    const chunks = await collectChunks(
      createTextAdapter().chatStream(chatOptions),
    )

    const contentChunks = chunks.filter(
      (c) => c.type === EventType.TEXT_MESSAGE_CONTENT,
    )
    const reasoningChunks = chunks.filter(
      (c) => c.type === EventType.REASONING_MESSAGE_CONTENT,
    )

    expect(reasoningChunks.map((c) => c.delta)).toEqual(['Thinking'])
    expect(contentChunks.map((c) => c.delta)).toEqual(['Hi', '\t', 'there'])
    expect(contentChunks.at(-1)?.content).toBe('Hi\tthere')
  })

  it('does not open a text message for whitespace-only text before a tool call', async () => {
    mocks.generateContentStreamSpy.mockResolvedValue(
      createStream([
        { candidates: [{ content: { parts: [{ text: '\n' }] } }] },
        {
          candidates: [
            {
              content: {
                parts: [
                  {
                    functionCall: {
                      id: 'call-1',
                      name: 'lookup_weather',
                      args: { city: 'Paris' },
                    },
                  },
                ],
              },
              finishReason: 'STOP',
            },
          ],
        },
      ]),
    )

    const chunks = await collectChunks(
      createTextAdapter().chatStream({
        ...chatOptions,
        tools: [weatherTool],
      }),
    )

    expect(chunks.map((c) => c.type)).not.toContain(
      EventType.TEXT_MESSAGE_START,
    )
    expect(chunks.map((c) => c.type)).not.toContain(
      EventType.TEXT_MESSAGE_CONTENT,
    )
    expect(chunks.map((c) => c.type)).toContain(EventType.TOOL_CALL_START)
  })

  it('reopens a fresh reasoning block when a thought follows a whitespace separator', async () => {
    mocks.generateContentStreamSpy.mockResolvedValue(
      createStream([
        { candidates: [{ content: { parts: [{ text: 'A' }] } }] },
        {
          candidates: [
            { content: { parts: [{ text: 'plan', thought: true }] } },
          ],
        },
        { candidates: [{ content: { parts: [{ text: ' ' }] } }] },
        {
          candidates: [
            { content: { parts: [{ text: 'later', thought: true }] } },
          ],
        },
        {
          candidates: [
            { content: { parts: [{ text: 'B' }] }, finishReason: 'STOP' },
          ],
        },
      ]),
    )

    const chunks = await collectChunks(
      createTextAdapter().chatStream(chatOptions),
    )

    expect(chunks.map((c) => c.type)).toEqual([
      EventType.RUN_STARTED,
      EventType.TEXT_MESSAGE_START,
      EventType.TEXT_MESSAGE_CONTENT,
      EventType.REASONING_START,
      EventType.REASONING_MESSAGE_START,
      EventType.REASONING_MESSAGE_CONTENT,
      EventType.REASONING_MESSAGE_END,
      EventType.REASONING_END,
      EventType.TEXT_MESSAGE_CONTENT,
      EventType.REASONING_START,
      EventType.REASONING_MESSAGE_START,
      EventType.REASONING_MESSAGE_CONTENT,
      EventType.REASONING_MESSAGE_END,
      EventType.REASONING_END,
      EventType.TEXT_MESSAGE_CONTENT,
      EventType.TEXT_MESSAGE_END,
      EventType.RUN_FINISHED,
    ])

    const reasoningBlocks = chunks.filter(
      (c) =>
        c.type === EventType.REASONING_START ||
        c.type === EventType.REASONING_MESSAGE_START ||
        c.type === EventType.REASONING_MESSAGE_CONTENT ||
        c.type === EventType.REASONING_MESSAGE_END ||
        c.type === EventType.REASONING_END,
    )
    const firstBlock = reasoningBlocks.slice(0, 5)
    const secondBlock = reasoningBlocks.slice(5, 10)
    const firstId = firstBlock[0]!.messageId
    const secondId = secondBlock[0]!.messageId

    expect(firstId).toBeTruthy()
    expect(secondId).toBeTruthy()
    expect(secondId).not.toBe(firstId)
    expect(firstBlock.every((c) => c.messageId === firstId)).toBe(true)
    expect(secondBlock.every((c) => c.messageId === secondId)).toBe(true)

    const contentChunks = chunks.filter(
      (c) => c.type === EventType.TEXT_MESSAGE_CONTENT,
    )
    expect(contentChunks.map((c) => c.delta)).toEqual(['A', ' ', 'B'])
    expect(contentChunks.at(-1)?.content).toBe('A B')
  })

  it('does not emit whitespace-only text after STOP closes the text message', async () => {
    mocks.generateContentStreamSpy.mockResolvedValue(
      createStream([
        { candidates: [{ content: { parts: [{ text: 'A' }] } }] },
        { candidates: [{ content: { parts: [] }, finishReason: 'STOP' }] },
        { candidates: [{ content: { parts: [{ text: ' ' }] } }] },
      ]),
    )

    const chunks = await collectChunks(
      createTextAdapter().chatStream(chatOptions),
    )

    expect(chunks.map((c) => c.type)).toEqual([
      EventType.RUN_STARTED,
      EventType.TEXT_MESSAGE_START,
      EventType.TEXT_MESSAGE_CONTENT,
      EventType.TEXT_MESSAGE_END,
      EventType.RUN_FINISHED,
    ])
  })

  it('keeps built-in tool replay order when whitespace follows a function call before trailing text', async () => {
    const fnCall = {
      functionCall: {
        id: 'call_1',
        name: 'lookup_weather',
        args: { city: 'Paris' },
      },
    }
    const toolCall = {
      toolCall: {
        id: 'search_1',
        toolType: 'GOOGLE_SEARCH_WEB',
        args: { queries: ['Paris'] },
      },
    }
    const toolResponse = {
      toolResponse: {
        id: 'search_1',
        toolType: 'GOOGLE_SEARCH_WEB',
        response: {},
      },
    }

    mocks.generateContentStreamSpy
      .mockResolvedValueOnce(
        createStream([
          {
            candidates: [
              {
                content: {
                  parts: [
                    { text: 'First' },
                    fnCall,
                    { text: ' ' },
                    toolCall,
                    toolResponse,
                    { text: 'Hello' },
                    { text: ' ' },
                    { text: 'World' },
                  ],
                },
                finishReason: 'STOP',
              },
            ],
          },
        ]),
      )
      .mockResolvedValueOnce(
        createStream([
          {
            candidates: [
              { content: { parts: [{ text: 'done' }] }, finishReason: 'STOP' },
            ],
          },
        ]),
      )

    for await (const _ of chat({
      threadId: 'thread-replay',
      adapter: new GeminiTextAdapter(
        { apiKey: 'test-key' },
        'gemini-3.6-flash',
      ),
      tools: [
        googleSearchTool(),
        { ...weatherTool, execute: async () => ({ temp: 20 }) },
      ],
      messages: [{ role: 'user', content: 'Check Paris.' }],
    })) {
      // consume
    }

    const [secondPayload] = mocks.generateContentStreamSpy.mock.calls[1]!
    const modelTurn = secondPayload.contents.find(
      (content: any) => content.role === 'model',
    )
    expect(modelTurn.parts).toEqual([
      { text: 'First' },
      fnCall,
      toolCall,
      toolResponse,
      { text: 'Hello World' },
    ])
  })
})
