import { describe, expect, it, vi } from 'vitest'
import { EventType, toolDefinition } from '@tanstack/ai/client'
import { z } from 'zod'
import { ChatClient } from '../src/chat-client'
import type { ConnectConnectionAdapter } from '../src/connection-adapters'
import type { StreamChunk } from '@tanstack/ai/client'

/**
 * Regression for https://github.com/TanStack/ai/issues/2464
 *
 * One `sendMessage()` whose first run asks for N client tools, followed by a
 * run that ends with a bare `RUN_FINISHED { finishReason: 'stop' }`, must make
 * two requests: the initial request and one continuation carrying every tool
 * result. A bare stop adds no assistant message, so the last assistant message
 * stays the completed tool-call turn and a second queued continuation check
 * used to resend byte-identical messages.
 */
function firstRoundChunks(
  toolCount: number,
  runId: string,
): Array<StreamChunk> {
  const chunks: Array<StreamChunk> = [
    {
      type: EventType.RUN_STARTED,
      threadId: 'thread-1',
      runId,
      timestamp: Date.now(),
    },
  ]
  for (let index = 0; index < toolCount; index++) {
    const toolCallId = `call-${String.fromCharCode(97 + index)}`
    chunks.push(
      {
        type: EventType.TOOL_CALL_START,
        toolCallId,
        toolCallName: 'echo',
        timestamp: Date.now(),
      },
      {
        type: EventType.TOOL_CALL_ARGS,
        toolCallId,
        delta: JSON.stringify({ text: toolCallId }),
        timestamp: Date.now(),
      },
      {
        type: EventType.TOOL_CALL_END,
        toolCallId,
        timestamp: Date.now(),
      },
    )
  }
  chunks.push({
    type: EventType.RUN_FINISHED,
    threadId: 'thread-1',
    runId,
    timestamp: Date.now(),
    metadata: { tanstack: { finishReason: 'tool_calls' } },
  } as StreamChunk)
  return chunks
}

function followUpChunks(
  runId: string,
  followUpText: string | null,
): Array<StreamChunk> {
  const chunks: Array<StreamChunk> = [
    {
      type: EventType.RUN_STARTED,
      threadId: 'thread-1',
      runId,
      timestamp: Date.now(),
    },
  ]
  if (followUpText !== null) {
    chunks.push(
      {
        type: EventType.TEXT_MESSAGE_START,
        messageId: `msg-${runId}`,
        role: 'assistant',
        timestamp: Date.now(),
      },
      {
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId: `msg-${runId}`,
        delta: followUpText,
        timestamp: Date.now(),
      },
      {
        type: EventType.TEXT_MESSAGE_END,
        messageId: `msg-${runId}`,
        timestamp: Date.now(),
      },
    )
  }
  chunks.push({
    type: EventType.RUN_FINISHED,
    threadId: 'thread-1',
    runId,
    timestamp: Date.now(),
    metadata: { tanstack: { finishReason: 'stop' } },
  } as StreamChunk)
  return chunks
}

async function send(
  toolCount: number,
  followUpText: string | null,
): Promise<{ executed: Array<string>; requests: Array<string> }> {
  const executed: Array<string> = []
  const requests: Array<string> = []
  const connection: ConnectConnectionAdapter = {
    // eslint-disable-next-line @typescript-eslint/require-await
    async *connect(messages) {
      requests.push(JSON.stringify(messages))
      const runId = `run-${requests.length}`
      const chunks =
        requests.length === 1
          ? firstRoundChunks(toolCount, runId)
          : followUpChunks(runId, followUpText)
      for (const chunk of chunks) yield chunk
    },
  }

  const echo = toolDefinition({
    name: 'echo',
    description: 'Echo the text back',
    inputSchema: z.object({ text: z.string() }),
  }).client((args) => {
    executed.push(args.text)
    return { echoed: args.text }
  })

  const client = new ChatClient({
    threadId: 'thread-1',
    connection,
    tools: [echo],
  })

  await client.sendMessage('go')
  // Let every queued continuation check run to completion.
  await vi.waitFor(() => expect(client.getIsLoading()).toBe(false))
  await new Promise((resolve) => setTimeout(resolve, 50))
  return { executed, requests }
}

describe('client tool continuation runs once per round (issue #2464)', () => {
  it('one client tool plus a bare stop makes two requests', async () => {
    const { executed, requests } = await send(1, null)
    expect(executed).toEqual(['call-a'])
    expect(requests).toHaveLength(2)
  })

  it('two client tools plus a bare stop make two requests with distinct payloads', async () => {
    const { executed, requests } = await send(2, null)
    expect(executed).toEqual(['call-a', 'call-b'])
    expect(requests).toHaveLength(2)
    expect(requests[1]).not.toBe(requests[0])
  })

  it('three client tools plus a bare stop make two requests', async () => {
    const { executed, requests } = await send(3, null)
    expect(executed).toEqual(['call-a', 'call-b', 'call-c'])
    expect(requests).toHaveLength(2)
  })

  it('two client tools with follow-up text make two requests', async () => {
    const { executed, requests } = await send(2, 'all done')
    expect(executed).toEqual(['call-a', 'call-b'])
    expect(requests).toHaveLength(2)
  })
})
