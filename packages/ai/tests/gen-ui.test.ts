import { describe, expect, it } from 'vitest'
import {
  StreamProcessor,
  chat,
  defineActivityType,
  defineGenUIAdapter,
  genUI,
} from '../src/index'
import type { StreamChunk, UIMessage } from '../src/index'

const customUiActivity = defineActivityType({
  activityType: 'custom-ui',
  contentSchema: {
    '~standard': {
      version: 1,
      vendor: 'test',
      validate: (value: unknown) => ({ value: value as Record<string, any> }),
    },
  },
})

function mockAdapter(argsPayload: unknown) {
  const calls: Array<{
    tools: Array<{ name: string }>
    systemPrompts: Array<unknown>
    messages: Array<{ role: string; content: unknown }>
  }> = []

  const turns: Array<Array<Record<string, unknown> & { type: string }>> = [
    [
      { type: 'RUN_STARTED', runId: 'r1', threadId: 't' },
      {
        type: 'TOOL_CALL_START',
        toolCallId: 'call1',
        toolCallName: 'render_custom',
      },
      {
        type: 'TOOL_CALL_ARGS',
        toolCallId: 'call1',
        delta: JSON.stringify(argsPayload),
      },
      { type: 'TOOL_CALL_END', toolCallId: 'call1' },
      {
        type: 'RUN_FINISHED',
        runId: 'r1',
        threadId: 't',
        finishReason: 'tool_calls',
      },
    ],
    [
      { type: 'RUN_STARTED', runId: 'r2', threadId: 't' },
      { type: 'TEXT_MESSAGE_START', messageId: 'm2', role: 'assistant' },
      { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm2', delta: 'done' },
      { type: 'TEXT_MESSAGE_END', messageId: 'm2' },
      {
        type: 'RUN_FINISHED',
        runId: 'r2',
        threadId: 't',
        finishReason: 'stop',
      },
    ],
  ]

  const adapter = {
    kind: 'text',
    name: 'mock',
    model: 'test-model',
    '~types': {},
    chatStream: (opts: (typeof calls)[number]) => {
      calls.push(opts)
      const chunks = turns[calls.length - 1] ?? []
      return (async function* () {
        for (const c of chunks) yield { timestamp: Date.now(), ...c }
      })()
    },
    structuredOutput: async () => ({ data: {}, rawText: '{}' }),
  }

  return {
    adapter: adapter as unknown as Parameters<typeof chat>[0]['adapter'],
    calls,
  }
}

describe('core genUI middleware', () => {
  it('wires a custom GenUIAdapter into chat() without duplicate prompts across iterations', async () => {
    let disposed = 0
    const customAdapter = defineGenUIAdapter({
      name: 'custom-ui',
      server: {
        tool: {
          name: 'render_custom',
          description: 'Render custom UI',
          inputSchema: {
            type: 'object',
            properties: { title: { type: 'string' } },
            required: ['title'],
          },
        },
        instructions: 'Use render_custom to render cards.',
        createSession() {
          return {
            execute(args, context) {
              const payload = args as { title: string }
              context?.emitActivity?.(
                customUiActivity,
                `custom-ui:${context.toolCallId}`,
                { title: payload.title },
              )
              return { status: 'rendered', title: payload.title }
            },
            dispose() {
              disposed++
            },
          }
        },
      },
    })

    const { adapter, calls } = mockAdapter({ title: 'Hello' })
    const stream = chat({
      adapter,
      threadId: 't',
      messages: [{ role: 'user', content: 'draw card' }],
      middleware: [genUI({ adapter: customAdapter })],
    }) as AsyncIterable<StreamChunk>

    const processor = new StreamProcessor()
    for await (const chunk of stream) processor.processChunk(chunk)
    const messages = processor.getMessages() as Array<UIMessage>

    expect(calls[0]?.tools.map((t) => t.name)).toContain('render_custom')
    expect(calls[0]?.systemPrompts).toEqual([
      'Use render_custom to render cards.',
    ])
    // Second iteration must not duplicate instructions
    expect(calls[1]?.systemPrompts).toEqual([
      'Use render_custom to render cards.',
    ])

    const toolMessage = calls[1]?.messages.find((m) => m.role === 'tool')
    expect(JSON.parse(String(toolMessage?.content))).toEqual({
      status: 'rendered',
      title: 'Hello',
    })

    const activity = messages.find((m) => m.role === 'activity')
    expect(activity?.parts[0]).toMatchObject({
      type: 'activity',
      activityType: 'custom-ui',
      content: { title: 'Hello' },
    })
    expect(disposed).toBe(1)
  })
})
