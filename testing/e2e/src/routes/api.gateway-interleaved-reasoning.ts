import { createFileRoute } from '@tanstack/react-router'
import { StreamProcessor, chat } from '@tanstack/ai'
import { createVercelGatewayText } from '@tanstack/ai-vercel-gateway'
import { openaiCompatibleText } from '@tanstack/ai-openai/compatible'
import type { AnyTextAdapter } from '@tanstack/ai'

const LLMOCK_DEFAULT_BASE = process.env.LLMOCK_URL || 'http://127.0.0.1:4010'
const DUMMY_KEY = 'sk-e2e-test-dummy-key'
const baseURL = `${LLMOCK_DEFAULT_BASE}/gateway-interleaved-reasoning/v1`

/** Runs chat() on a stream whose `delta.reasoning` is interleaved with text. */
export const Route = createFileRoute('/api/gateway-interleaved-reasoning')({
  server: {
    handlers: {
      POST: async () => {
        const gateway = createVercelGatewayText('openai/gpt-5.5', DUMMY_KEY, {
          api: 'chat',
          baseURL,
        })
        const compatible = openaiCompatibleText('gpt-5.5', {
          apiKey: DUMMY_KEY,
          baseURL,
        })
        return Response.json({
          gateway: await runChat(gateway),
          compatible: await runChat(compatible),
        })
      },
    },
  },
})

/** Runs chat() with `adapter` and returns its events and assistant parts. */
async function runChat(adapter: AnyTextAdapter) {
  const events: Array<{ type: string; messageId?: string }> = []
  const processor = new StreamProcessor()
  for await (const chunk of chat({
    threadId: 'gateway-interleaved-reasoning',
    adapter,
    messages: [{ role: 'user', content: 'Interleaved reasoning' }],
  })) {
    processor.processChunk(chunk)
    events.push({
      type: chunk.type,
      ...('messageId' in chunk && typeof chunk.messageId === 'string'
        ? { messageId: chunk.messageId }
        : {}),
    })
  }
  const assistant = processor.getMessages().find((m) => m.role === 'assistant')
  return { events, parts: assistant?.parts ?? [] }
}
