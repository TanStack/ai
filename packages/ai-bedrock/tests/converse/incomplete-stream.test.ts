import { describe, expect, it } from 'vitest'
import { EventType, chat } from '@tanstack/ai'
import { resolveDebugOption } from '@tanstack/ai/adapter-internals'
import { BedrockConverseTextAdapter } from '../../src/adapters/converse-text'
import type { ConverseStreamOutput } from '@aws-sdk/client-bedrock-runtime'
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

class StubAdapter extends BedrockConverseTextAdapter<typeof model> {
  protected override async sendStream(): Promise<
    AsyncIterable<ConverseStreamOutput>
  > {
    return (async function* () {
      for (const event of cutEvents) yield event as ConverseStreamOutput
    })()
  }
}

const adapter = new StubAdapter({ apiKey: 'k' }, model)

const chatOptions = (signal?: AbortSignal) => ({
  threadId: 'thread-1',
  logger: resolveDebugOption(false),
  model,
  messages: [{ role: 'user' as const, content: 'Clean up /data/repo' }],
  ...(signal && { request: { signal } }),
})

const outputSchema = { type: 'object', properties: { n: { type: 'number' } } }

/** Collect a stream. With a controller, abort as soon as the first chunk arrives. */
async function collect(
  stream: AsyncIterable<StreamChunk>,
  controller?: AbortController,
) {
  const chunks: Array<StreamChunk> = []
  for await (const chunk of stream) {
    chunks.push(chunk)
    controller?.abort()
  }
  return chunks
}

const isIncomplete = (chunk: StreamChunk | undefined) =>
  chunk?.type === EventType.RUN_ERROR && chunk.code === 'incomplete-stream'

describe('Bedrock Converse stream that ends without messageStop', () => {
  it('ends chat() with incomplete-stream, keeps the text, and skips onFinish', async () => {
    const calls = { finish: 0, error: 0 }
    const chunks = await collect(
      chat({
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
      }),
    )
    const types = chunks.map((chunk) => chunk.type)
    expect(isIncomplete(chunks.at(-1))).toBe(true)
    expect(types).not.toContain(EventType.RUN_FINISHED)
    expect(types).not.toContain(EventType.TOOL_CALL_END)
    expect(types).toContain(EventType.TEXT_MESSAGE_END)
    expect(calls).toEqual({ finish: 0, error: 1 })
  })

  it('does not report an aborted chatStream', async () => {
    const controller = new AbortController()
    const chunks = await collect(
      adapter.chatStream(chatOptions(controller.signal)),
      controller,
    )
    expect(chunks.some((chunk) => chunk.type === EventType.RUN_ERROR)).toBe(
      false,
    )
    expect(chunks.some((chunk) => chunk.type === EventType.RUN_FINISHED)).toBe(
      false,
    )
  })

  it('ends structuredOutputStream with incomplete-stream', async () => {
    const chunks = await collect(
      adapter.structuredOutputStream({
        chatOptions: chatOptions(),
        outputSchema,
      }),
    )
    expect(isIncomplete(chunks.at(-1))).toBe(true)
    expect(chunks.some((chunk) => chunk.type === EventType.RUN_FINISHED)).toBe(
      false,
    )
  })

  it('does not report an aborted structuredOutputStream', async () => {
    const controller = new AbortController()
    const chunks = await collect(
      adapter.structuredOutputStream({
        chatOptions: chatOptions(controller.signal),
        outputSchema,
      }),
      controller,
    )
    expect(chunks.some((chunk) => chunk.type === EventType.RUN_ERROR)).toBe(
      false,
    )
  })
})
