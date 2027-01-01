import { createFileRoute } from '@tanstack/react-router'
import { generateImage } from '@tanstack/ai'
import { otelMiddleware } from '@tanstack/ai/middlewares/otel'
import type { Provider } from '@/lib/types'
import { createImageAdapter } from '@/lib/media-providers'
import { createLocalCaptureTracer } from '@/lib/otel-local-tracer'
import { recordFromBody } from '@/lib/request-body'

/**
 * Drives `generateImage` with `otelMiddleware` against the same aimock mount
 * the image-gen feature tests use, and returns the captured spans. End-to-end
 * proof that the unified middleware emits a `gen_ai.*` span tagged
 * `image_generation` for a non-chat activity — the same `otelMiddleware` value
 * used for chat, passed through the media `middleware` slot.
 */
export const Route = createFileRoute('/api/otel-media')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        await import('@/lib/llmock-server').then((m) => m.ensureLLMock())

        try {
          const body: unknown = await request.json()
          const data = recordFromBody(body)
          const prompt = data.prompt
          const provider = data.provider
          if (typeof prompt !== 'string' || typeof provider !== 'string') {
            throw new Error('Missing required fields: prompt/provider')
          }

          const testId =
            typeof data.testId === 'string' ? data.testId : undefined
          const aimockPort =
            typeof data.aimockPort === 'number' ? data.aimockPort : undefined
          const adapter = createImageAdapter(
            provider as Provider,
            aimockPort,
            testId,
          )
          const { tracer, spans } = createLocalCaptureTracer()

          if (data.deadlineTest === true) {
            const events: Array<string> = []
            let signal: AbortSignal | undefined
            let uploadDone: Promise<void> | undefined
            let reportedUsage: unknown
            const providerUsage = {
              promptTokens: 5,
              completionTokens: 2,
              totalTokens: 7,
            }
            const deadlineAdapter = {
              ...adapter,
              kind: 'image',
              name: adapter.name,
              model: adapter.model,
              generateImages: async (...args: Array<any>) => ({
                ...(await adapter.generateImages(...args)),
                usage: providerUsage,
              }),
            }
            try {
              await generateImage({
                threadId: 'deadline-media',
                adapter: deadlineAdapter,
                prompt,
                timeout: 2_000,
                abortSignal: new AbortController().signal,
                middleware: [
                  {
                    name: 'delayed-upload',
                    onStart(ctx) {
                      signal = ctx.signal
                      ctx.resultTransforms.push(async (result) => {
                        uploadDone = new Promise((resolve) =>
                          setTimeout(resolve, 2_500),
                        )
                        await uploadDone
                        return result
                      })
                    },
                    onUsage(_ctx, usage) {
                      reportedUsage = usage
                      events.push('usage')
                    },
                    onAbort() {
                      events.push('abort')
                    },
                    onFinish() {
                      events.push('finish')
                    },
                    onError() {
                      events.push('error')
                    },
                  },
                  otelMiddleware({ tracer }),
                ],
              })
              return Response.json({ outcome: 'resolved', events })
            } catch (error) {
              await uploadDone
              return Response.json({
                outcome: error instanceof Error ? error.name : String(error),
                events,
                aborted: signal?.aborted,
                uploadStarted: !!uploadDone,
                usage: reportedUsage,
                spans,
              })
            }
          }

          await generateImage({
            threadId: 'otel-media',
            adapter,
            prompt,
            middleware: [otelMiddleware({ tracer, captureContent: true })],
          })

          return new Response(JSON.stringify({ ok: true, spans }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        } catch (error) {
          return new Response(
            JSON.stringify({
              ok: false,
              error: error instanceof Error ? error.message : String(error),
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }
      },
    },
  },
})
