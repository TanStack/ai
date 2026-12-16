import { createFileRoute } from '@tanstack/react-router'
import { chat, toServerSentEventsResponse } from '@tanstack/ai'
import { createTextAdapter } from '@/lib/providers'
import type { AbortInfo, ModelMessage } from '@tanstack/ai'
import type { Provider } from '@/lib/types'

export const Route = createFileRoute('/api/chat-timeout')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const body = (await request.json()) as {
          provider?: Provider
          mode?: 'stream' | 'sse' | 'non-streaming'
          timeout?: number
          aimockPort?: number
          testId?: string
        }
        const provider: Provider = body.provider ?? 'openai'
        const mode = body.mode ?? 'stream'
        const timeout = body.timeout ?? 300
        const messages: Array<ModelMessage> = [
          { role: 'user', content: '[abort-test] tell me a long story' },
        ]
        const { adapter } = createTextAdapter(
          provider,
          undefined,
          body.aimockPort,
          body.testId,
        )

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

        try {
          if (mode === 'non-streaming') {
            await chat({
              adapter,
              threadId: 'chat-timeout-non-streaming',
              messages,
              stream: false,
              timeout,
              middleware: [
                {
                  name: 'timeout-observer',
                  onAbort: (_ctx, info) => {
                    abortInfos.push(info)
                  },
                  onError: () => {
                    errorCount++
                  },
                  onFinish: () => {
                    finishCount++
                  },
                },
              ],
            })
          } else {
            for await (const _chunk of chat({
              adapter,
              threadId: 'chat-timeout-stream',
              messages,
              timeout,
              middleware: [
                {
                  name: 'timeout-observer',
                  onAbort: (_ctx, info) => {
                    abortInfos.push(info)
                  },
                  onError: () => {
                    errorCount++
                  },
                  onFinish: () => {
                    finishCount++
                  },
                },
              ],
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
