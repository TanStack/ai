import { createFileRoute } from '@tanstack/react-router'
import { EventType, chat, toolDefinition } from '@tanstack/ai'
import { ChatClient } from '@tanstack/ai-client'
import {
  memoryPersistence,
  reconstructChat,
  withPersistence,
} from '@tanstack/ai-persistence'
import type { AdapterYieldChunk, AnyTextAdapter } from '@tanstack/ai'

const lookup = toolDefinition({
  name: 'lookup',
  description: 'Look up an account',
})

/** The first model call asks for the client tool. Each later call answers. */
function scriptedAdapter() {
  let calls = 0
  return {
    kind: 'text',
    name: 'multi-client-tool',
    model: 'mock',
    '~types': {},
    chatStream: ({ threadId, runId }: { threadId: string; runId: string }) => {
      const call = calls++
      return (async function* (): AsyncGenerator<AdapterYieldChunk> {
        yield { type: EventType.RUN_STARTED, threadId, runId }
        if (call === 0) {
          yield {
            type: EventType.TOOL_CALL_START,
            toolCallId: 'call-1',
            toolCallName: 'lookup',
          }
          yield {
            type: EventType.TOOL_CALL_ARGS,
            toolCallId: 'call-1',
            delta: '{}',
          }
        } else {
          yield {
            type: EventType.TEXT_MESSAGE_CONTENT,
            messageId: `answer-${call}`,
            delta: `answer ${call}`,
          }
        }
        yield {
          type: EventType.RUN_FINISHED,
          threadId,
          runId,
          finishReason: call === 0 ? 'tool_calls' : 'stop',
        }
      })()
    },
    structuredOutput: () => Promise.resolve({ data: {}, rawText: '{}' }),
  } as unknown as AnyTextAdapter
}

async function until(done: () => boolean) {
  for (let i = 0; i < 500; i++) {
    if (done()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('Timed out')
}

/**
 * Two `ChatClient`s, as two tabs, restore the same pending client tool. Both
 * run it and submit at the same time, so the server rejects one with
 * `conflict`. The route then sends a message from the rejected client.
 *
 * The clients run in this handler, so both submissions overlap on every run.
 */
export const Route = createFileRoute('/api/multi-client-tool')({
  server: {
    handlers: {
      POST: async () => {
        const threadId = 'multi-client-tool'
        const persistence = memoryPersistence()
        const adapter = scriptedAdapter()
        const middleware = [withPersistence(persistence)]

        for await (const _chunk of chat({
          adapter,
          threadId,
          runId: 'run-paused',
          messages: [{ role: 'user', content: 'Look up the account' }],
          tools: [lookup],
          middleware,
        })) {
          // Drain the turn. It pauses on the client tool.
        }

        let toolRuns = 0
        let release = () => {}
        const bothRunning = new Promise<void>((resolve) => {
          release = resolve
        })
        const rejected: Array<number> = []
        const clients = [0, 1].map(
          (index) =>
            new ChatClient({
              threadId,
              persistence: true,
              tools: [
                lookup.client(async () => {
                  toolRuns++
                  if (toolRuns === 2) release()
                  await bothRunning
                  return `result ${index}`
                }),
              ],
              connection: {
                hydrate: async () => {
                  const response = await reconstructChat(
                    persistence,
                    new Request(`http://localhost/?threadId=${threadId}`),
                  )
                  return response.json()
                },
                async *connect(messages, _data, _signal, context) {
                  for await (const chunk of chat({
                    adapter,
                    threadId,
                    runId: context?.runId,
                    parentRunId: context?.parentRunId,
                    resume: context?.resume,
                    messages: context?.resume ? [] : messages,
                    tools: [lookup],
                    middleware,
                  })) {
                    if (
                      chunk.type === EventType.RUN_ERROR &&
                      chunk.metadata?.tanstack?.interruptErrors?.some(
                        (error) => error.code === 'conflict',
                      )
                    ) {
                      rejected.push(index)
                    }
                    yield chunk
                  }
                },
              },
            }),
        )

        try {
          for (const client of clients) client.attach()
          await until(() => rejected.length > 0)
          const client = clients[rejected[0] ?? 0]
          if (!client) throw new Error('No rejected client')
          await until(() => client.getInterruptDescriptors().length === 0)
          await client.sendMessage('Continue')
          return Response.json({
            ok: true,
            rejected: rejected.length,
            toolRuns,
            texts: client
              .getMessages()
              .flatMap((message) =>
                message.parts.flatMap((part) =>
                  part.type === 'text' ? [part.content] : [],
                ),
              ),
          })
        } catch (error) {
          return Response.json({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          })
        } finally {
          for (const client of clients) client.dispose()
        }
      },
    },
  },
})
