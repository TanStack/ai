import { describe, expect, it } from 'vitest'
import { EventType, chat } from '@tanstack/ai'
import { resolveDebugOption } from '@tanstack/ai/adapter-internals'
import { BedrockConverseTextAdapter } from '../../src/adapters/converse-text'
import type {
  ConverseStreamCommandInput,
  ConverseStreamOutput,
} from '@aws-sdk/client-bedrock-runtime'
import type { StreamChunk } from '@tanstack/ai'

const model = 'us.amazon.nova-pro-v1:0'

type Fixture = { [K in keyof ConverseStreamOutput]?: unknown }

/** A ConverseStream cut off mid tool call: no contentBlockStop, no messageStop. */
const cutEvents: Array<Fixture> = [
  { messageStart: { role: 'assistant' } },
  {
    contentBlockDelta: {
      contentBlockIndex: 0,
      delta: { text: 'Let me clean that up.' },
    },
  },
  { contentBlockStop: { contentBlockIndex: 0 } },
  {
    contentBlockStart: {
      contentBlockIndex: 1,
      start: { toolUse: { toolUseId: 'tooluse_1', name: 'delete_files' } },
    },
  },
  {
    contentBlockDelta: {
      contentBlockIndex: 1,
      delta: { toolUse: { input: '{"path": "/data/repo' } },
    },
  },
]

const completeEvents: Array<Fixture> = [
  ...cutEvents,
  { contentBlockStop: { contentBlockIndex: 1 } },
  { messageStop: { stopReason: 'tool_use' } },
  { metadata: { usage: { inputTokens: 5, outputTokens: 6, totalTokens: 11 } } },
]

class StubAdapter extends BedrockConverseTextAdapter<typeof model> {
  events: Array<Fixture> = []

  protected override async sendStream(
    _input: ConverseStreamCommandInput,
  ): Promise<AsyncIterable<ConverseStreamOutput>> {
    const events = this.events
    return (async function* () {
      for (const event of events) yield event as ConverseStreamOutput
    })()
  }
}

async function runChat(events: Array<Fixture>) {
  const adapter = new StubAdapter({ apiKey: 'k' }, model)
  adapter.events = events
  const chunks: Array<StreamChunk> = []
  const calls = { finish: 0, error: 0 }
  for await (const chunk of chat({
    adapter,
    threadId: 'repro',
    messages: [{ role: 'user', content: 'Clean up /data/repo' }],
    middleware: [
      {
        name: 'observe',
        onFinish: () => {
          calls.finish++
        },
        onError: () => {
          calls.error++
        },
      },
    ],
  })) {
    chunks.push(chunk)
  }
  return { chunks, calls }
}

describe('Bedrock Converse stream that ends without messageStop', () => {
  it('ends the run with an incomplete-stream RUN_ERROR and skips onFinish', async () => {
    const { chunks, calls } = await runChat(cutEvents)
    expect(chunks.at(-1)).toMatchObject({
      type: 'RUN_ERROR',
      code: 'incomplete-stream',
    })
    expect(chunks.some((chunk) => chunk.type === 'RUN_FINISHED')).toBe(false)
    expect(calls).toEqual({ finish: 0, error: 1 })
  })

  it('does not close a tool call whose input never finished', async () => {
    const { chunks } = await runChat(cutEvents)
    expect(chunks.some((chunk) => chunk.type === 'TOOL_CALL_END')).toBe(false)
  })

  it('keeps the partial text and closes TEXT_MESSAGE_END', async () => {
    const { chunks } = await runChat(cutEvents)
    expect(
      chunks.some(
        (chunk) =>
          chunk.type === 'TEXT_MESSAGE_CONTENT' &&
          chunk.delta === 'Let me clean that up.',
      ),
    ).toBe(true)
    expect(chunks.some((chunk) => chunk.type === 'TEXT_MESSAGE_END')).toBe(true)
  })

  it('still finishes a stream that sent messageStop', async () => {
    const { chunks, calls } = await runChat(completeEvents)
    const last = chunks.at(-1)
    expect(last?.type).toBe('RUN_FINISHED')
    expect(
      (last?.metadata as { tanstack?: { finishReason?: string } } | undefined)
        ?.tanstack?.finishReason,
    ).toBe('tool_calls')
    expect(chunks.some((chunk) => chunk.type === 'TOOL_CALL_END')).toBe(true)
    expect(calls).toEqual({ finish: 1, error: 0 })
  })

  it('does not report an abort as an incomplete stream', async () => {
    const controller = new AbortController()
    class AbortableStubAdapter extends BedrockConverseTextAdapter<typeof model> {
      protected override async sendStream(): Promise<
        AsyncIterable<ConverseStreamOutput>
      > {
        return (async function* () {
          yield cutEvents[0] as ConverseStreamOutput
          yield cutEvents[1] as ConverseStreamOutput
        })()
      }
    }

    const adapter = new AbortableStubAdapter({ apiKey: 'k' }, model)
    const chunks: Array<StreamChunk> = []
    for await (const chunk of adapter.chatStream({
      threadId: 'thread-1',
      logger: resolveDebugOption(false),
      model,
      messages: [{ role: 'user', content: 'Hi' }],
      request: { signal: controller.signal },
    })) {
      chunks.push(chunk)
      if (chunk.type === EventType.TEXT_MESSAGE_CONTENT) controller.abort()
    }

    expect(
      chunks.some(
        (chunk) =>
          chunk.type === EventType.RUN_ERROR &&
          chunk.code === 'incomplete-stream',
      ),
    ).toBe(false)
    expect(chunks.some((chunk) => chunk.type === EventType.RUN_FINISHED)).toBe(
      false,
    )
  })

  it('reports incomplete-stream on structuredOutputStream when messageStop is missing', async () => {
    const adapter = new StubAdapter({ apiKey: 'k' }, model)
    adapter.events = [
      { messageStart: { role: 'assistant' } },
      {
        contentBlockStart: {
          contentBlockIndex: 0,
          start: { toolUse: { toolUseId: 's', name: 'structured_output' } },
        },
      },
      {
        contentBlockDelta: {
          contentBlockIndex: 0,
          delta: { toolUse: { input: '{"n":' } },
        },
      },
    ]

    const chunks: Array<{ type: string; code?: string }> = []
    for await (const chunk of adapter.structuredOutputStream({
      chatOptions: {
        threadId: 'thread-1',
        logger: resolveDebugOption(false),
        model,
        messages: [{ role: 'user', content: 'go' }],
      },
      outputSchema: { type: 'object', properties: { n: { type: 'number' } } },
    })) {
      chunks.push(chunk as { type: string; code?: string })
    }

    expect(chunks.at(-1)).toMatchObject({
      type: EventType.RUN_ERROR,
      code: 'incomplete-stream',
    })
    expect(chunks.some((chunk) => chunk.type === EventType.RUN_FINISHED)).toBe(
      false,
    )
  })
})
