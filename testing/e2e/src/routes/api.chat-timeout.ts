import { createFileRoute } from '@tanstack/react-router'
import { chat, defineAgent, toServerSentEventsResponse } from '@tanstack/ai'
import { createTextAdapter } from '@/lib/providers'
import type { AbortInfo, ModelMessage } from '@tanstack/ai'
import type { Provider } from '@/lib/types'

export const Route = createFileRoute('/api/chat-timeout')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const body = (await request.json()) as {
          provider?: Provider
          mode?:
            | 'stream'
            | 'sse'
            | 'non-streaming'
            | 'mcp-stalled'
            | 'mcp-close-stalled'
            | 'finish-error-overrun'
            | 'routed-main-finish-error'
            | 'routed-main-provider-error'
          timeout?: number
          aimockPort?: number
          testId?: string
        }
        const provider: Provider = body.provider ?? 'openai'
        const mode = body.mode ?? 'stream'
        const timeout = body.timeout ?? 300
        const messages: Array<ModelMessage> = [
          {
            role: 'user',
            content:
              mode === 'finish-error-overrun' ||
              mode === 'routed-main-finish-error'
                ? '[chat] recommend a guitar'
                : '[abort-test] tell me a long story',
          },
        ]
        const { adapter } = createTextAdapter(
          provider,
          undefined,
          body.aimockPort,
          body.testId,
        )
        const effectiveAdapter =
          mode === 'routed-main-provider-error'
            ? Object.assign(adapter, {
                chatStream: async function* () {
                  yield* []
                  throw new Error('routed main provider failed')
                },
              })
            : adapter

        if (mode === 'sse') {
          const stream = chat({
            adapter,
            threadId: 'chat-timeout-sse',
            messages,
            timeout,
          })
          return toServerSentEventsResponse(stream)
        }

        const abortInfos: Array<AbortInfo> = []
        let errorCount = 0
        let finishCount = 0

        const abortController =
          mode === 'routed-main-finish-error' ||
          mode === 'routed-main-provider-error'
            ? new AbortController()
            : undefined
        const observerMiddleware = [
          {
            name: 'timeout-observer',
            onAbort: (_ctx: unknown, info: AbortInfo) => {
              abortInfos.push(info)
            },
            onError: async () => {
              errorCount++
              if (mode === 'routed-main-provider-error') {
                abortController?.abort(new Error('late caller abort'))
                await Promise.resolve()
              }
            },
            onFinish: async () => {
              finishCount++
              if (mode === 'finish-error-overrun') {
                await new Promise((resolve) =>
                  setTimeout(resolve, timeout + 80),
                )
                throw new Error('onFinish failed after deadline')
              }
              if (mode === 'routed-main-finish-error') {
                abortController?.abort(new Error('late caller abort'))
                await Promise.resolve()
                throw new Error('routed main onFinish failed')
              }
            },
          },
        ]

        try {
          if (
            mode === 'non-streaming' ||
            mode === 'mcp-stalled' ||
            mode === 'mcp-close-stalled' ||
            mode === 'finish-error-overrun' ||
            mode === 'routed-main-finish-error' ||
            mode === 'routed-main-provider-error'
          ) {
            await chat({
              adapter: effectiveAdapter,
              threadId: `chat-timeout-${mode}`,
              messages,
              stream: false,
              timeout,
              ...(abortController ? { abortController } : {}),
              ...(mode === 'routed-main-finish-error' ||
              mode === 'routed-main-provider-error'
                ? {
                    subagents: {
                      agents: [
                        defineAgent({
                          name: 'worker',
                          description: 'Unused worker',
                          run: async () => 'worker',
                        }),
                      ],
                      router: () => ['main'],
                    },
                  }
                : {}),
              ...(mode === 'mcp-stalled' || mode === 'mcp-close-stalled'
                ? {
                    mcp: {
                      clients: [
                        {
                          tools:
                            mode === 'mcp-stalled'
                              ? () => new Promise(() => {})
                              : async () => [],
                          close:
                            mode === 'mcp-close-stalled'
                              ? () => new Promise(() => {})
                              : async () => {},
                        },
                      ],
                    },
                  }
                : {}),
              middleware: observerMiddleware,
            })
          } else {
            for await (const _chunk of chat({
              adapter,
              threadId: 'chat-timeout-stream',
              messages,
              timeout,
              middleware: observerMiddleware,
            })) {
              // drain until timeout
            }
          }
          return Response.json({
            timedOut: false,
            abortInfos,
            errorCount,
            finishCount,
          })
        } catch (error) {
          const err = error as { name?: string; message?: string }
          return Response.json({
            timedOut: true,
            errorName: err?.name,
            errorMessage: err?.message,
            abortInfos,
            errorCount,
            finishCount,
          })
        }
      },
    },
  },
})
