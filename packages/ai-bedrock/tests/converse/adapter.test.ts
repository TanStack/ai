import { describe, expect, it } from 'vitest'
import { CONTEXT_OVERFLOW_CODE, EventType } from '@tanstack/ai'
import { resolveDebugOption } from '@tanstack/ai/adapter-internals'
import { BedrockConverseTextAdapter } from '../../src/adapters/converse-text'
import type * as BedrockRuntime from '@aws-sdk/client-bedrock-runtime'
import type {
  ConverseCommandInput,
  ConverseCommandOutput,
  ConverseStreamCommandInput,
  ConverseStreamOutput,
} from '@aws-sdk/client-bedrock-runtime'
import type { AdapterYieldChunk, TextOptions, Tool } from '@tanstack/ai'

/**
 * Subclass that overrides the protected SDK seams so no real AWS call happens.
 * The adapter's translation logic (buildInput, lifecycle wiring) is exercised
 * end-to-end against canned Converse SDK shapes.
 */
class StubAdapter extends BedrockConverseTextAdapter<'us.amazon.nova-pro-v1:0'> {
  streamEvents: Array<ConverseStreamOutput> = []
  nonStreamOutput: ConverseCommandOutput =
    {} as unknown as ConverseCommandOutput
  capturedStreamInput?: ConverseStreamCommandInput
  capturedInput?: ConverseCommandInput

  protected override async sendStream(
    input: ConverseStreamCommandInput,
  ): Promise<AsyncIterable<ConverseStreamOutput>> {
    this.capturedStreamInput = input
    const evs = this.streamEvents
    return (async function* () {
      for (const e of evs) yield e
    })()
  }

  protected override async send(
    input: ConverseCommandInput,
  ): Promise<ConverseCommandOutput> {
    this.capturedInput = input
    return this.nonStreamOutput
  }
}

const testLogger = resolveDebugOption(false)

/** Minimal TextOptions for the stub. */
function textOptions(overrides: Partial<TextOptions> = {}): TextOptions {
  return {
    threadId: 'thread-1',
    model: 'us.amazon.nova-pro-v1:0',
    messages: [{ role: 'user', content: 'hi' }],
    logger: testLogger,
    ...overrides,
  }
}

describe('BedrockConverseTextAdapter', () => {
  it('exposes name "bedrock-converse" and kind "text"', () => {
    const a = new BedrockConverseTextAdapter(
      { apiKey: 'k' },
      'us.amazon.nova-pro-v1:0',
    )
    expect(a.name).toBe('bedrock-converse')
    expect(a.kind).toBe('text')
  })

  it('streams text through chatStream', async () => {
    const a = new StubAdapter({ apiKey: 'k' }, 'us.amazon.nova-pro-v1:0')
    a.streamEvents = [
      { messageStart: { role: 'assistant' } },
      { contentBlockDelta: { delta: { text: 'hi' }, contentBlockIndex: 0 } },
      { messageStop: { stopReason: 'end_turn' } },
      // SDK boundary: the metadata event requires `metrics` too — narrow the
      // canned shape through `unknown` rather than spell out every field.
      {
        metadata: {
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        },
      } as unknown as ConverseStreamOutput,
    ]
    const types: Array<string> = []
    for await (const c of a.chatStream(textOptions())) {
      types.push(c.type)
    }
    expect(types).toContain(EventType.TEXT_MESSAGE_CONTENT)
    expect(types).toContain(EventType.RUN_FINISHED)
  })

  it('writes system and tool cachePoints into the Converse request', async () => {
    const a = new StubAdapter({ apiKey: 'k' }, 'us.amazon.nova-pro-v1:0')
    a.streamEvents = [{ messageStop: { stopReason: 'end_turn' } }]
    const tool: Tool = {
      name: 'lookup',
      description: 'd',
      inputSchema: { type: 'object', properties: {} },
      metadata: { cachePoint: { type: 'default' } },
    }
    for await (const _c of a.chatStream(
      textOptions({
        systemPrompts: [
          { content: 'stable', metadata: { cachePoint: { type: 'default' } } },
        ],
        tools: [tool],
      }),
    )) {
      // drain
    }
    expect(a.capturedStreamInput?.system).toEqual([
      { text: 'stable' },
      { cachePoint: { type: 'default' } },
    ])
    expect(a.capturedStreamInput?.toolConfig?.tools?.[1]).toEqual({
      cachePoint: { type: 'default' },
    })
  })

  it('maps modelOptions sampling + stop into Converse inferenceConfig', async () => {
    const a = new StubAdapter({ apiKey: 'k' }, 'us.amazon.nova-pro-v1:0')
    a.streamEvents = [{ messageStop: { stopReason: 'end_turn' } }]
    for await (const _ of a.chatStream(
      textOptions({
        modelOptions: {
          temperature: 0.5,
          top_p: 0.9,
          max_completion_tokens: 128,
          stop: ['STOP'],
        },
      }),
    )) {
      // drain
    }
    expect(a.capturedStreamInput?.inferenceConfig).toEqual({
      temperature: 0.5,
      topP: 0.9,
      maxTokens: 128,
      stopSequences: ['STOP'],
    })
  })

  it.each(['priority', 'default', 'flex', 'reserved'] as const)(
    'forwards request metadata and the %s service tier to ConverseStream',
    async (serviceTier) => {
      const a = new StubAdapter({ apiKey: 'k' }, 'us.amazon.nova-pro-v1:0')
      const requestMetadata = {
        application: 'my-app',
        environment: 'production',
      }
      for await (const _ of a.chatStream(
        textOptions({ modelOptions: { requestMetadata, serviceTier } }),
      )) {
        // drain
      }
      expect(a.capturedStreamInput).toMatchObject({
        requestMetadata,
        serviceTier: { type: serviceTier },
      })
      expect(a.capturedStreamInput).not.toHaveProperty('inferenceConfig')
      expect(a.capturedStreamInput).not.toHaveProperty(
        'additionalModelRequestFields',
      )
    },
  )

  it('forwards request metadata without a service tier', async () => {
    const a = new StubAdapter({ apiKey: 'k' }, 'us.amazon.nova-pro-v1:0')
    const requestMetadata = { application: 'my-app' }
    for await (const _ of a.chatStream(
      textOptions({ modelOptions: { requestMetadata } }),
    )) {
      // drain
    }
    expect(a.capturedStreamInput?.requestMetadata).toEqual(requestMetadata)
    expect(a.capturedStreamInput).not.toHaveProperty('serviceTier')
  })

  it('forwards a service tier without request metadata', async () => {
    const a = new StubAdapter({ apiKey: 'k' }, 'us.amazon.nova-pro-v1:0')
    for await (const _ of a.chatStream(
      textOptions({ modelOptions: { serviceTier: 'priority' } }),
    )) {
      // drain
    }
    expect(a.capturedStreamInput?.serviceTier).toEqual({ type: 'priority' })
    expect(a.capturedStreamInput).not.toHaveProperty('requestMetadata')
  })

  it('omits request metadata and service tier when not configured', async () => {
    const a = new StubAdapter({ apiKey: 'k' }, 'us.amazon.nova-pro-v1:0')
    for await (const _ of a.chatStream(textOptions())) {
      // drain
    }
    expect(a.capturedStreamInput).toBeDefined()
    expect(a.capturedStreamInput).not.toHaveProperty('requestMetadata')
    expect(a.capturedStreamInput).not.toHaveProperty('serviceTier')
  })

  it('sends tool history as text when the request has no tools', async () => {
    const a = new StubAdapter({ apiKey: 'k' }, 'us.amazon.nova-pro-v1:0')
    a.streamEvents = [{ messageStop: { stopReason: 'end_turn' } }]
    for await (const _ of a.chatStream(
      textOptions({
        messages: [
          { role: 'user', content: 'weather?' },
          {
            role: 'assistant',
            content: null,
            toolCalls: [
              {
                id: 't1',
                type: 'function',
                function: { name: 'getWeather', arguments: '{"city":"Paris"}' },
              },
            ],
          },
          { role: 'tool', content: 'sunny', toolCallId: 't1' },
        ],
      }),
    )) {
      // drain
    }
    // Bedrock answers 400 to toolUse / toolResult blocks without a toolConfig.
    expect(a.capturedStreamInput?.toolConfig).toBeUndefined()
    expect(a.capturedStreamInput?.messages).toEqual([
      { role: 'user', content: [{ text: 'weather?' }] },
      {
        role: 'assistant',
        content: [{ text: '[Tool call t1 getWeather({"city":"Paris"})]' }],
      },
      { role: 'user', content: [{ text: '[Tool result t1: sunny]' }] },
    ])
  })

  it('keeps tool result images when it sends tool history as text', async () => {
    const a = new StubAdapter({ apiKey: 'k' }, 'us.amazon.nova-pro-v1:0')
    a.streamEvents = [{ messageStop: { stopReason: 'end_turn' } }]
    for await (const _ of a.chatStream(
      textOptions({
        messages: [
          {
            role: 'assistant',
            content: null,
            toolCalls: [
              {
                id: 't1',
                type: 'function',
                function: { name: 'screenshot', arguments: '{}' },
              },
            ],
          },
          {
            role: 'tool',
            content: [
              { type: 'text', content: 'the page' },
              {
                type: 'image',
                source: {
                  type: 'data',
                  value: btoa('xy'),
                  mimeType: 'image/png',
                },
              },
            ],
            toolCallId: 't1',
          },
        ],
      }),
    )) {
      // drain
    }
    expect(a.capturedStreamInput?.messages?.[1]).toEqual({
      role: 'user',
      content: [
        { text: '[Tool result t1: the page]' },
        {
          image: {
            format: 'png',
            source: { bytes: new Uint8Array([120, 121]) },
          },
        },
      ],
    })
  })

  it('emits RUN_ERROR on an in-band Converse error event', async () => {
    const a = new StubAdapter({ apiKey: 'k' }, 'us.amazon.nova-pro-v1:0')
    a.streamEvents = [
      { messageStart: { role: 'assistant' } },
      {
        contentBlockDelta: { delta: { text: 'partial' }, contentBlockIndex: 0 },
      },
      // In-band server fault Bedrock delivers as a stream event, not a throw.
      {
        throttlingException: new Error('rate limited'),
      } as unknown as ConverseStreamOutput,
    ]
    const errors: Array<{ message?: string }> = []
    for await (const c of a.chatStream(textOptions())) {
      if (c.type === EventType.RUN_ERROR)
        errors.push(c as unknown as { message?: string })
    }
    expect(errors).toHaveLength(1)
    expect(errors[0]?.message).toMatch(/rate limited/)
  })

  it('emits RUN_ERROR when the stream seam throws', async () => {
    class ThrowingAdapter extends BedrockConverseTextAdapter<'us.amazon.nova-pro-v1:0'> {
      protected override async sendStream(): Promise<
        AsyncIterable<ConverseStreamOutput>
      > {
        throw new Error('boom')
      }
      protected override async send(): Promise<ConverseCommandOutput> {
        return {} as unknown as ConverseCommandOutput
      }
    }
    const a = new ThrowingAdapter({ apiKey: 'k' }, 'us.amazon.nova-pro-v1:0')
    const types: Array<string> = []
    for await (const c of a.chatStream(textOptions())) {
      types.push(c.type)
    }
    expect(types).toContain(EventType.RUN_ERROR)
  })

  it('returns parsed object from structuredOutput (forced tool)', async () => {
    const a = new StubAdapter({ apiKey: 'k' }, 'us.amazon.nova-pro-v1:0')
    a.nonStreamOutput = {
      output: {
        message: {
          role: 'assistant',
          content: [
            {
              toolUse: {
                toolUseId: 's',
                name: 'structured_output',
                input: { n: 5 },
              },
            },
          ],
        },
      },
      // SDK boundary: a real ConverseCommandOutput also carries stopReason /
      // usage / metrics / $metadata — narrow through `unknown` for the fixture.
    } as unknown as ConverseCommandOutput
    const res = await a.structuredOutput({
      chatOptions: textOptions({
        messages: [{ role: 'user', content: 'go' }],
        modelOptions: {
          requestMetadata: { application: 'my-app' },
          serviceTier: 'priority',
        },
      }),
      outputSchema: { type: 'object', properties: { n: { type: 'number' } } },
    })
    expect(res.data).toEqual({ n: 5 })
    expect(JSON.parse(res.rawText)).toEqual({ n: 5 })
    expect(a.capturedInput).toMatchObject({
      requestMetadata: { application: 'my-app' },
      serviceTier: { type: 'priority' },
    })
  })

  it('forwards cache counts from the structuredOutput usage', async () => {
    const a = new StubAdapter({ apiKey: 'k' }, 'us.amazon.nova-pro-v1:0')
    a.nonStreamOutput = {
      output: {
        message: {
          role: 'assistant',
          content: [
            {
              toolUse: {
                toolUseId: 's',
                name: 'structured_output',
                input: { n: 5 },
              },
            },
          ],
        },
      },
      usage: {
        inputTokens: 3,
        outputTokens: 4,
        totalTokens: 8416,
        cacheReadInputTokens: 8409,
        cacheWriteInputTokens: 0,
      },
    } as unknown as ConverseCommandOutput
    const res = await a.structuredOutput({
      chatOptions: textOptions({ messages: [{ role: 'user', content: 'go' }] }),
      outputSchema: { type: 'object', properties: { n: { type: 'number' } } },
    })
    expect(res.usage).toEqual({
      promptTokens: 8412,
      completionTokens: 4,
      totalTokens: 8416,
      promptTokensDetails: { cachedTokens: 8409, cacheWriteTokens: 0 },
    })
  })

  it('streams structured output through structuredOutputStream', async () => {
    const a = new StubAdapter({ apiKey: 'k' }, 'us.amazon.nova-pro-v1:0')
    const options = textOptions({
      messages: [{ role: 'user', content: 'go' }],
      modelOptions: {
        requestMetadata: { application: 'my-app' },
        serviceTier: 'flex',
      },
    })
    a.streamEvents = [
      { messageStart: { role: 'assistant' } },
      {
        contentBlockStart: {
          start: { toolUse: { toolUseId: 's', name: 'structured_output' } },
          contentBlockIndex: 0,
        },
      },
      {
        contentBlockDelta: {
          delta: { toolUse: { input: '{"n":5}' } },
          contentBlockIndex: 0,
        },
      },
      { contentBlockStop: { contentBlockIndex: 0 } },
      { messageStop: { stopReason: 'tool_use' } },
    ]
    const events: Array<AdapterYieldChunk> = []
    for await (const c of a.structuredOutputStream({
      chatOptions: options,
      outputSchema: { type: 'object', properties: { n: { type: 'number' } } },
    })) {
      events.push(c)
    }
    const complete = events.find(
      (e): e is Extract<AdapterYieldChunk, { type: 'CUSTOM' }> =>
        e.type === 'CUSTOM' &&
        'name' in e &&
        e.name === 'structured-output.complete',
    )
    expect(complete).toBeDefined()
    expect(complete?.value.object).toEqual({ n: 5 })
    expect(a.capturedStreamInput).toMatchObject({
      requestMetadata: { application: 'my-app' },
      serviceTier: { type: 'flex' },
    })
    // The forced-tool 'tool_use' stopReason is internal — a clean structured
    // run reports 'stop', not 'tool_calls'.
    const finished = events.find((e) => e.type === EventType.RUN_FINISHED)
    expect(
      (finished as { finishReason?: string } | undefined)?.finishReason,
    ).toBe('stop')
  })

  // Claude Opus 5.5 rejects a forced tool, so it answers with JSON text.
  function noForcedToolAdapter(): StubAdapter {
    const a = new StubAdapter({ apiKey: 'k' }, 'us.amazon.nova-pro-v1:0')
    // Not in the Bedrock catalog yet, so the test sets the id at runtime.
    Object.defineProperty(a, 'model', {
      value: 'us.anthropic.claude-opus-5-5-v1:0',
    })
    return a
  }

  it('parses the JSON text of a model that rejects a forced tool', async () => {
    const a = noForcedToolAdapter()
    a.nonStreamOutput = {
      output: {
        message: { role: 'assistant', content: [{ text: '{"n":5}' }] },
      },
      stopReason: 'end_turn',
    } as unknown as ConverseCommandOutput
    const res = await a.structuredOutput({
      chatOptions: textOptions(),
      outputSchema: { type: 'object', properties: { n: { type: 'number' } } },
    })
    expect(res.data).toEqual({ n: 5 })
    expect(res.rawText).toBe('{"n":5}')
  })

  it('streams the JSON text of a model that rejects a forced tool', async () => {
    const a = noForcedToolAdapter()
    a.streamEvents = [
      { messageStart: { role: 'assistant' } },
      { contentBlockDelta: { delta: { text: '{"n"' }, contentBlockIndex: 0 } },
      { contentBlockDelta: { delta: { text: ':5}' }, contentBlockIndex: 0 } },
      { contentBlockStop: { contentBlockIndex: 0 } },
      { messageStop: { stopReason: 'end_turn' } },
    ]
    const events: Array<AdapterYieldChunk> = []
    for await (const c of a.structuredOutputStream({
      chatOptions: textOptions(),
      outputSchema: { type: 'object', properties: { n: { type: 'number' } } },
    })) {
      events.push(c)
    }
    expect(events.map((e) => e.type)).toEqual([
      EventType.RUN_STARTED,
      EventType.TEXT_MESSAGE_START,
      EventType.TEXT_MESSAGE_CONTENT,
      EventType.TEXT_MESSAGE_CONTENT,
      EventType.TEXT_MESSAGE_END,
      EventType.CUSTOM,
      EventType.RUN_FINISHED,
    ])
    expect(events[5]).toMatchObject({
      name: 'structured-output.complete',
      value: { object: { n: 5 }, raw: '{"n":5}' },
    })
  })

  it('reports a max_tokens stop as truncation in structuredOutput', async () => {
    const a = new StubAdapter({ apiKey: 'k' }, 'us.amazon.nova-pro-v1:0')
    a.nonStreamOutput = {
      output: {
        message: {
          role: 'assistant',
          content: [
            {
              toolUse: { toolUseId: 's', name: 'structured_output', input: {} },
            },
          ],
        },
      },
      stopReason: 'max_tokens',
    } as unknown as ConverseCommandOutput
    await expect(
      a.structuredOutput({
        chatOptions: textOptions({
          messages: [{ role: 'user', content: 'go' }],
        }),
        outputSchema: { type: 'object', properties: { n: { type: 'number' } } },
      }),
    ).rejects.toThrow(/maximum token limit was reached/)
  })

  it('reports a max_tokens stop as truncation in structuredOutputStream', async () => {
    const a = new StubAdapter({ apiKey: 'k' }, 'us.amazon.nova-pro-v1:0')
    a.streamEvents = [
      { messageStart: { role: 'assistant' } },
      {
        contentBlockStart: {
          start: { toolUse: { toolUseId: 's', name: 'structured_output' } },
          contentBlockIndex: 0,
        },
      },
      {
        contentBlockDelta: {
          delta: { toolUse: { input: '{"n":' } },
          contentBlockIndex: 0,
        },
      },
      { contentBlockStop: { contentBlockIndex: 0 } },
      { messageStop: { stopReason: 'max_tokens' } },
    ]
    const events: Array<AdapterYieldChunk> = []
    for await (const c of a.structuredOutputStream({
      chatOptions: textOptions({ messages: [{ role: 'user', content: 'go' }] }),
      outputSchema: { type: 'object', properties: { n: { type: 'number' } } },
    })) {
      events.push(c)
    }
    const runError = events.find((e) => e.type === EventType.RUN_ERROR)
    expect((runError as { code?: string } | undefined)?.code).toBe('max_tokens')
  })

  it('reports model_context_window_exceeded as context_overflow in structuredOutput', async () => {
    const a = new StubAdapter({ apiKey: 'k' }, 'us.amazon.nova-pro-v1:0')
    a.nonStreamOutput = {
      output: {
        message: {
          role: 'assistant',
          content: [
            {
              toolUse: { toolUseId: 's', name: 'structured_output', input: {} },
            },
          ],
        },
      },
      stopReason: 'model_context_window_exceeded',
      usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
    } as unknown as ConverseCommandOutput
    await expect(
      a.structuredOutput({
        chatOptions: textOptions({
          messages: [{ role: 'user', content: 'go' }],
        }),
        outputSchema: { type: 'object', properties: { n: { type: 'number' } } },
      }),
    ).rejects.toMatchObject({
      code: CONTEXT_OVERFLOW_CODE,
      usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120 },
    })
  })

  it('reports model_context_window_exceeded as context_overflow RUN_ERROR in structuredOutputStream', async () => {
    const a = new StubAdapter({ apiKey: 'k' }, 'us.amazon.nova-pro-v1:0')
    a.streamEvents = [
      { messageStart: { role: 'assistant' } },
      {
        contentBlockStart: {
          start: { toolUse: { toolUseId: 's', name: 'structured_output' } },
          contentBlockIndex: 0,
        },
      },
      {
        contentBlockDelta: {
          delta: { toolUse: { input: '{"n":1}' } },
          contentBlockIndex: 0,
        },
      },
      { contentBlockStop: { contentBlockIndex: 0 } },
      { messageStop: { stopReason: 'model_context_window_exceeded' } },
      {
        metadata: {
          usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 },
        },
      },
    ] as unknown as Array<ConverseStreamOutput>
    const events: Array<AdapterYieldChunk> = []
    for await (const c of a.structuredOutputStream({
      chatOptions: textOptions({ messages: [{ role: 'user', content: 'go' }] }),
      outputSchema: { type: 'object', properties: { n: { type: 'number' } } },
    })) {
      events.push(c)
    }
    const runError = events.find((e) => e.type === EventType.RUN_ERROR)
    expect(runError).toMatchObject({
      type: EventType.RUN_ERROR,
      code: CONTEXT_OVERFLOW_CODE,
      usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120 },
    })
    expect(events.some((e) => e.type === EventType.RUN_FINISHED)).toBe(false)
    expect(
      events.some(
        (e) =>
          e.type === EventType.CUSTOM &&
          e.name === 'structured-output.complete',
      ),
    ).toBe(false)
  })

  it('folds trailing metadata usage into the structuredOutputStream RUN_FINISHED (#1278)', async () => {
    const a = new StubAdapter({ apiKey: 'k' }, 'us.amazon.nova-pro-v1:0')
    a.streamEvents = [
      { messageStart: { role: 'assistant' } },
      {
        contentBlockStart: {
          start: { toolUse: { toolUseId: 's', name: 'structured_output' } },
          contentBlockIndex: 0,
        },
      },
      {
        contentBlockDelta: {
          delta: { toolUse: { input: '{"n":5}' } },
          contentBlockIndex: 0,
        },
      },
      { contentBlockStop: { contentBlockIndex: 0 } },
      { messageStop: { stopReason: 'tool_use' } },
      // SDK boundary: the metadata event requires `metrics` too — narrow the
      // canned shape through `unknown` rather than spell out every field.
      {
        metadata: {
          usage: { inputTokens: 7, outputTokens: 11, totalTokens: 18 },
        },
      } as unknown as ConverseStreamOutput,
    ]
    const events: Array<AdapterYieldChunk> = []
    for await (const c of a.structuredOutputStream({
      chatOptions: textOptions({ messages: [{ role: 'user', content: 'go' }] }),
      outputSchema: { type: 'object', properties: { n: { type: 'number' } } },
    })) {
      events.push(c)
    }
    const finished = events.filter((e) => e.type === EventType.RUN_FINISHED)
    expect(finished).toHaveLength(1)
    // Usage arrives on the trailing metadata event, after messageStop, yet is
    // folded into the single terminal RUN_FINISHED.
    expect(
      (
        finished[0] as {
          usage?: {
            promptTokens: number
            completionTokens: number
            totalTokens: number
          }
        }
      ).usage,
    ).toEqual({ promptTokens: 7, completionTokens: 11, totalTokens: 18 })
  })

  it('forwards cache counts from the structuredOutputStream metadata usage', async () => {
    const a = new StubAdapter({ apiKey: 'k' }, 'us.amazon.nova-pro-v1:0')
    a.streamEvents = [
      { messageStart: { role: 'assistant' } },
      {
        contentBlockStart: {
          start: { toolUse: { toolUseId: 's', name: 'structured_output' } },
          contentBlockIndex: 0,
        },
      },
      {
        contentBlockDelta: {
          delta: { toolUse: { input: '{"n":5}' } },
          contentBlockIndex: 0,
        },
      },
      { contentBlockStop: { contentBlockIndex: 0 } },
      { messageStop: { stopReason: 'tool_use' } },
      {
        metadata: {
          usage: {
            inputTokens: 3,
            outputTokens: 4,
            totalTokens: 8416,
            cacheReadInputTokens: 8409,
            cacheWriteInputTokens: 0,
          },
        },
      } as unknown as ConverseStreamOutput,
    ]
    const events: Array<AdapterYieldChunk> = []
    for await (const c of a.structuredOutputStream({
      chatOptions: textOptions({ messages: [{ role: 'user', content: 'go' }] }),
      outputSchema: { type: 'object', properties: { n: { type: 'number' } } },
    })) {
      events.push(c)
    }
    const finished = events.find((e) => e.type === EventType.RUN_FINISHED)
    expect((finished as { usage?: unknown }).usage).toEqual({
      promptTokens: 8412,
      completionTokens: 4,
      totalTokens: 8416,
      promptTokensDetails: { cachedTokens: 8409, cacheWriteTokens: 0 },
    })
  })

  it('omits usage from the structuredOutputStream RUN_FINISHED when no metadata event arrives (#1278)', async () => {
    const a = new StubAdapter({ apiKey: 'k' }, 'us.amazon.nova-pro-v1:0')
    a.streamEvents = [
      { messageStart: { role: 'assistant' } },
      {
        contentBlockStart: {
          start: { toolUse: { toolUseId: 's', name: 'structured_output' } },
          contentBlockIndex: 0,
        },
      },
      {
        contentBlockDelta: {
          delta: { toolUse: { input: '{"n":5}' } },
          contentBlockIndex: 0,
        },
      },
      { contentBlockStop: { contentBlockIndex: 0 } },
      { messageStop: { stopReason: 'tool_use' } },
    ]
    const events: Array<AdapterYieldChunk> = []
    for await (const c of a.structuredOutputStream({
      chatOptions: textOptions({ messages: [{ role: 'user', content: 'go' }] }),
      outputSchema: { type: 'object', properties: { n: { type: 'number' } } },
    })) {
      events.push(c)
    }
    const finished = events.filter((e) => e.type === EventType.RUN_FINISHED)
    expect(finished).toHaveLength(1)
    // A run with no usage signal must stay distinguishable from a zero-cost
    // one: the key is absent, not a zero-filled object.
    expect(finished[0]).not.toHaveProperty('usage')
  })

  it('rejects a non-forced tool-use block in structuredOutput', async () => {
    const a = new StubAdapter({ apiKey: 'k' }, 'us.amazon.nova-pro-v1:0')
    // The model emitted a different (hallucinated/leftover) tool — its input
    // must NOT be returned as the structured result; structuredOutput throws.
    a.nonStreamOutput = {
      output: {
        message: {
          role: 'assistant',
          content: [
            {
              toolUse: {
                toolUseId: 'x',
                name: 'some_other_tool',
                input: { wrong: true },
              },
            },
          ],
        },
      },
    } as unknown as ConverseCommandOutput
    await expect(
      a.structuredOutput({
        chatOptions: textOptions({
          messages: [{ role: 'user', content: 'go' }],
        }),
        outputSchema: { type: 'object', properties: { n: { type: 'number' } } },
      }),
    ).rejects.toThrow(/no forced-tool output/)
  })

  it('emits RUN_ERROR(empty-response) when structuredOutputStream yields no content', async () => {
    const a = new StubAdapter({ apiKey: 'k' }, 'us.amazon.nova-pro-v1:0')
    a.streamEvents = [
      { messageStart: { role: 'assistant' } },
      { messageStop: { stopReason: 'end_turn' } },
    ]
    const errors = [] as Array<{ code?: string }>
    for await (const c of a.structuredOutputStream({
      chatOptions: textOptions({ messages: [{ role: 'user', content: 'go' }] }),
      outputSchema: { type: 'object', properties: { n: { type: 'number' } } },
    })) {
      if (c.type === EventType.RUN_ERROR)
        errors.push(c as unknown as { code?: string })
    }
    expect(errors).toHaveLength(1)
    expect(errors[0]?.code).toBe('empty-response')
  })

  it('emits RUN_ERROR(parse-error) when structuredOutputStream content is invalid JSON', async () => {
    const a = new StubAdapter({ apiKey: 'k' }, 'us.amazon.nova-pro-v1:0')
    a.streamEvents = [
      { messageStart: { role: 'assistant' } },
      {
        contentBlockStart: {
          start: { toolUse: { toolUseId: 's', name: 'structured_output' } },
          contentBlockIndex: 0,
        },
      },
      {
        contentBlockDelta: {
          // Truncated/invalid JSON fragment — JSON.parse will throw.
          delta: { toolUse: { input: '{"n":' } },
          contentBlockIndex: 0,
        },
      },
      { messageStop: { stopReason: 'tool_use' } },
    ]
    const errors = [] as Array<{ code?: string }>
    for await (const c of a.structuredOutputStream({
      chatOptions: textOptions({ messages: [{ role: 'user', content: 'go' }] }),
      outputSchema: { type: 'object', properties: { n: { type: 'number' } } },
    })) {
      if (c.type === EventType.RUN_ERROR)
        errors.push(c as unknown as { code?: string })
    }
    expect(errors).toHaveLength(1)
    expect(errors[0]?.code).toBe('parse-error')
  })

  it('reports guardrail_intervened as content_filter when structured JSON is complete', async () => {
    const a = new StubAdapter({ apiKey: 'k' }, 'us.amazon.nova-pro-v1:0')
    a.streamEvents = [
      { messageStart: { role: 'assistant' } },
      {
        contentBlockStart: {
          start: { toolUse: { toolUseId: 's', name: 'structured_output' } },
          contentBlockIndex: 0,
        },
      },
      {
        contentBlockDelta: {
          delta: { toolUse: { input: '{"n":5}' } },
          contentBlockIndex: 0,
        },
      },
      { messageStop: { stopReason: 'guardrail_intervened' } },
    ]
    const events: Array<AdapterYieldChunk> = []
    for await (const c of a.structuredOutputStream({
      chatOptions: textOptions({ messages: [{ role: 'user', content: 'go' }] }),
      outputSchema: { type: 'object', properties: { n: { type: 'number' } } },
    })) {
      events.push(c)
    }
    const finished = events.find((e) => e.type === EventType.RUN_FINISHED)
    expect(
      (finished as { finishReason?: string } | undefined)?.finishReason,
    ).toBe('content_filter')
  })

  it.each(['', '{"n":'] as const)(
    'reports guardrail_intervened as content_filter when structured output is %j',
    async (input) => {
      const a = new StubAdapter({ apiKey: 'k' }, 'us.amazon.nova-pro-v1:0')
      a.streamEvents = [
        { messageStart: { role: 'assistant' } },
        ...(input
          ? [
              {
                contentBlockStart: {
                  start: {
                    toolUse: { toolUseId: 's', name: 'structured_output' },
                  },
                  contentBlockIndex: 0,
                },
              },
              {
                contentBlockDelta: {
                  delta: { toolUse: { input } },
                  contentBlockIndex: 0,
                },
              },
            ]
          : []),
        { messageStop: { stopReason: 'guardrail_intervened' } },
      ]
      const errors = [] as Array<{ code?: string }>
      for await (const c of a.structuredOutputStream({
        chatOptions: textOptions({
          messages: [{ role: 'user', content: 'go' }],
        }),
        outputSchema: {
          type: 'object',
          properties: { n: { type: 'number' } },
        },
      })) {
        if (c.type === EventType.RUN_ERROR)
          errors.push(c as unknown as { code?: string })
      }
      expect(errors).toHaveLength(1)
      expect(errors[0]?.code).toBe('content_filter')
    },
  )

  describe('reports the provider usage when structured output fails', () => {
    // SDK boundary: the metadata event requires `metrics` too.
    const metadataEvent = {
      metadata: {
        usage: { inputTokens: 7, outputTokens: 11, totalTokens: 18 },
      },
    } as unknown as ConverseStreamOutput
    const expectedUsage = {
      promptTokens: 7,
      completionTokens: 11,
      totalTokens: 18,
    }
    const toolStart: ConverseStreamOutput = {
      contentBlockStart: {
        start: { toolUse: { toolUseId: 's', name: 'structured_output' } },
        contentBlockIndex: 0,
      },
    }
    const toolInput = (input: string): ConverseStreamOutput => ({
      contentBlockDelta: {
        delta: { toolUse: { input } },
        contentBlockIndex: 0,
      },
    })

    it.each([
      [
        'max_tokens',
        [
          toolStart,
          toolInput('{"n":'),
          { messageStop: { stopReason: 'max_tokens' } },
          metadataEvent,
        ],
      ],
      [
        'empty-response',
        [{ messageStop: { stopReason: 'end_turn' } }, metadataEvent],
      ],
      [
        'parse-error',
        [
          toolStart,
          toolInput('{"n":'),
          { messageStop: { stopReason: 'tool_use' } },
          metadataEvent,
        ],
      ],
      [
        'ThrottlingException',
        [
          toolStart,
          toolInput('{"n":5}'),
          { messageStop: { stopReason: 'tool_use' } },
          metadataEvent,
          {
            throttlingException: new Error('rate limited'),
          } as unknown as ConverseStreamOutput,
        ],
      ],
    ] satisfies Array<[string, Array<ConverseStreamOutput>]>)(
      'on the structuredOutputStream RUN_ERROR (%s)',
      async (_, streamEvents) => {
        const a = new StubAdapter({ apiKey: 'k' }, 'us.amazon.nova-pro-v1:0')
        a.streamEvents = [
          { messageStart: { role: 'assistant' } },
          ...streamEvents,
        ]
        const errors: Array<AdapterYieldChunk> = []
        for await (const c of a.structuredOutputStream({
          chatOptions: textOptions({
            messages: [{ role: 'user', content: 'go' }],
          }),
          outputSchema: {
            type: 'object',
            properties: { n: { type: 'number' } },
          },
        })) {
          if (c.type === EventType.RUN_ERROR) errors.push(c)
        }
        expect(errors).toHaveLength(1)
        expect((errors[0] as { usage?: unknown }).usage).toEqual(expectedUsage)
      },
    )

    it.each([
      [
        'max_tokens',
        {
          stopReason: 'max_tokens',
          output: {
            message: {
              role: 'assistant',
              content: [
                {
                  toolUse: {
                    toolUseId: 's',
                    name: 'structured_output',
                    input: {},
                  },
                },
              ],
            },
          },
        },
      ],
      [
        'guardrail_intervened',
        {
          stopReason: 'guardrail_intervened',
          output: {
            message: { role: 'assistant', content: [{ text: 'Blocked.' }] },
          },
        },
      ],
    ])('on the structuredOutput error (%s)', async (_, outcome) => {
      const a = new StubAdapter({ apiKey: 'k' }, 'us.amazon.nova-pro-v1:0')
      a.nonStreamOutput = {
        ...outcome,
        usage: { inputTokens: 7, outputTokens: 11, totalTokens: 18 },
      } as unknown as ConverseCommandOutput
      await expect(
        a.structuredOutput({
          chatOptions: textOptions({
            messages: [{ role: 'user', content: 'go' }],
          }),
          outputSchema: {
            type: 'object',
            properties: { n: { type: 'number' } },
          },
        }),
      ).rejects.toMatchObject({ usage: expectedUsage })
    })
  })

  it('prefers the bearer auth scheme for a token (SDK defaults to SigV4 otherwise)', () => {
    class Probe extends BedrockConverseTextAdapter<'us.amazon.nova-pro-v1:0'> {
      bearer(token: string) {
        return this.buildClientConfig(
          { kind: 'bearer' as const, token },
          'us-east-1',
          undefined,
        )
      }
    }
    const a = new Probe({ apiKey: 'k' }, 'us.amazon.nova-pro-v1:0')
    const cfg = a.bearer('ABSK-test-token')
    // Without authSchemePreference the SDK tries SigV4 first and the token is
    // ignored — this is the contract that keeps API-key auth working.
    expect(cfg.authSchemePreference).toEqual(['httpBearerAuth'])
    expect(cfg.token).toEqual({ token: 'ABSK-test-token' })
  })

  it('registers a build middleware that applies defaultHeaders', async () => {
    type Middleware = (
      next: (args: unknown) => unknown,
    ) => (args: unknown) => unknown
    const added: Array<Middleware> = []
    class FakeClient {
      middlewareStack = { add: (mw: Middleware) => added.push(mw) }
    }
    class Probe extends BedrockConverseTextAdapter<'us.amazon.nova-pro-v1:0'> {
      protected override importBedrockRuntime() {
        return Promise.resolve({
          BedrockRuntimeClient: FakeClient,
        } as unknown as typeof BedrockRuntime)
      }
      client() {
        return this.getClient()
      }
    }
    const a = new Probe(
      { apiKey: 'k', defaultHeaders: { 'X-Gateway': 'yes' } },
      'us.amazon.nova-pro-v1:0',
    )
    expect(await a.client()).toBeInstanceOf(FakeClient)
    expect(added).toHaveLength(1)

    const request = { headers: { host: 'bedrock' } }
    const next = (args: unknown) => args
    added[0]!(next)({ request })
    expect(request.headers).toEqual({ host: 'bedrock', 'X-Gateway': 'yes' })
  })

  it('declares it does not support combined tools and schema', () => {
    const a = new BedrockConverseTextAdapter(
      { apiKey: 'k' },
      'us.amazon.nova-pro-v1:0',
    )
    expect(a.supportsCombinedToolsAndSchema()).toBe(false)
  })
})
