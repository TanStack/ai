import { createFileRoute } from '@tanstack/react-router'
import { chat, createChatOptions, toolDefinition } from '@tanstack/ai'
import { otelMiddleware } from '@tanstack/ai/middlewares/otel'
import { fakeText } from '@tanstack/ai/testing'
import { createToolBridgeCore } from '@tanstack/ai-sandbox'
import { createOpenaiChatCompletions } from '@tanstack/ai-openai'
import { createOpenRouterText } from '@tanstack/ai-openrouter'
import { z } from 'zod'
import { createLocalCaptureTracer } from '@/lib/otel-local-tracer'
import { createTextAdapter } from '@/lib/providers'

const LLMOCK_DEFAULT_BASE = process.env.LLMOCK_URL || 'http://127.0.0.1:4010'
const DUMMY_KEY = 'sk-e2e-test-dummy-key'
const weatherTool = toolDefinition({
  name: 'get_weather',
  description: 'Get weather',
  inputSchema: z.object({ city: z.string() }),
}).server(async ({ city }) => ({ city, temperature: 72, condition: 'sunny' }))

/**
 * Drives a chat adapter with `otelMiddleware` against the existing
 * hand-crafted aimock mounts that report rich usage, and returns the captured
 * spans. Companion E2E proof for full-usage span emission (#721):
 *
 * - `provider: 'openai'` → `/openai-usage-details` mount, whose trailing usage
 *   chunk carries `total_tokens`, `prompt_tokens_details.cached_tokens`, and
 *   `completion_tokens_details.reasoning_tokens`.
 * - `provider: 'openrouter'` → `/openrouter-cost` mount, whose trailing usage
 *   chunk carries `cost` / `cost_details`.
 * - `provider: 'multimodal'` → the `/openai-usage-details` mount with an
 *   image part and `captureContent: true`, so the spec can check the image
 *   URL survives into `gen_ai.input.messages` (#1525).
 * - `provider: 'sandbox-bridge'` → no aimock mount. A `fakeText` adapter calls
 *   `get_weather` through `createToolBridgeCore`, so the spec can check that
 *   the bridged call gets an `execute_tool` span. Exempt from the aimock
 *   policy: `fakeText` answers, never an LLM provider.
 *
 * The spec asserts the corresponding `gen_ai.usage.*` / `tanstack.ai.usage.*`
 * attributes land on the iteration and root spans.
 */
export const Route = createFileRoute('/api/otel-usage')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        let provider = 'openai'
        let testId: string | undefined
        try {
          const body = (await request.json()) as {
            provider?: string
            testId?: string
          }
          if (typeof body.provider === 'string') provider = body.provider
          if (typeof body.testId === 'string') testId = body.testId
        } catch {
          // No/invalid body — default provider.
        }

        const { tracer, spans } = createLocalCaptureTracer()
        if (provider === 'sandbox-bridge') {
          const adapter = fakeText()
          adapter.setResponses([
            async ({ request: call }) => {
              const bridge = createToolBridgeCore(call.tools ?? [], {
                threadId: call.threadId,
              })
              const reply = await bridge.callTool('get_weather', {
                city: 'Paris',
              })
              const text = reply.content[0]!.text
              if (reply.isError) throw new Error(text)
              return { text }
            },
          ])
          const { text } = await chat({
            adapter,
            threadId: 'otel-bridge',
            messages: [{ role: 'user', content: 'Weather in Paris?' }],
            tools: [weatherTool],
            middleware: [otelMiddleware({ tracer })],
            stream: false,
          })
          return Response.json({ text, spans })
        }

        const adapter =
          provider === 'tool-loop'
            ? createTextAdapter('openai', undefined, undefined, testId).adapter
            : provider === 'openrouter'
              ? createOpenRouterText('openai/gpt-4o', DUMMY_KEY, {
                  serverURL: `${LLMOCK_DEFAULT_BASE}/openrouter-cost/v1`,
                })
              : createOpenaiChatCompletions('gpt-4o', DUMMY_KEY, {
                  baseURL: `${LLMOCK_DEFAULT_BASE}/openai-usage-details/v1`,
                })

        try {
          for await (const _chunk of chat({
            threadId: 'otel-usage',
            ...createChatOptions({ adapter }),
            messages: [
              provider === 'multimodal'
                ? {
                    role: 'user',
                    content: [
                      { type: 'text', content: 'describe this' },
                      {
                        type: 'image',
                        source: {
                          type: 'url',
                          value: 'https://example.com/cat.png',
                          mimeType: 'image/png',
                        },
                      },
                    ],
                  }
                : {
                    role: 'user',
                    content:
                      provider === 'tool-loop' ? '[with-tool] run test' : 'hi',
                  },
            ],
            ...(provider === 'tool-loop' ? { tools: [weatherTool] } : {}),
            middleware: [
              otelMiddleware({
                tracer,
                captureContent: provider === 'multimodal',
              }),
            ],
          })) {
            // Drain — the assertions live on the captured spans.
          }
        } catch (error) {
          return new Response(
            JSON.stringify({
              ok: false,
              error: error instanceof Error ? error.message : String(error),
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
        }

        return new Response(JSON.stringify({ ok: true, spans }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      },
    },
  },
})
