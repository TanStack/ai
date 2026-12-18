import { createFileRoute } from '@tanstack/react-router'
import { chat } from '@tanstack/ai'
import { GeminiTextAdapter } from '@tanstack/ai-gemini'
import { vertexText } from '@tanstack/ai-vertex'
import { vertexE2eConfig } from '@/lib/vertex-e2e'
import type { ModelMessage } from '@tanstack/ai'

const LLMOCK_DEFAULT_BASE = process.env.LLMOCK_URL || 'http://127.0.0.1:4010'
const MODEL = 'gemini-3.7-flash'

const MESSAGES: Array<ModelMessage> = [
  { role: 'user', content: 'Fetch both pages' },
  {
    role: 'assistant',
    content: '',
    toolCalls: [
      {
        id: 'call-1',
        type: 'function',
        function: { name: 'webfetch', arguments: '{"url":"a"}' },
      },
      {
        id: 'call-2',
        type: 'function',
        function: { name: 'webfetch', arguments: '{"url":"b"}' },
      },
    ],
  },
  { role: 'tool', toolCallId: 'call-1', content: 'page a' },
  {
    role: 'tool',
    toolCallId: 'call-2',
    content: [
      { type: 'text', content: 'page b' },
      {
        type: 'image',
        source: { type: 'data', value: 'BBBB', mimeType: 'image/png' },
      },
    ],
  },
  { role: 'user', content: 'Try again' },
]

async function runCase(
  adapter: ReturnType<typeof vertexText> | GeminiTextAdapter<typeof MODEL>,
  threadId: string,
) {
  let text = ''
  let error: string | undefined
  try {
    for await (const chunk of chat({
      threadId,
      adapter,
      messages: MESSAGES,
    })) {
      if (chunk.type === 'TEXT_MESSAGE_CONTENT') text += chunk.delta
      if (chunk.type === 'RUN_ERROR') error = chunk.message
    }
  } catch (caught) {
    error = caught instanceof Error ? caught.message : String(caught)
  }
  return {
    ok: error === undefined,
    error,
    contents: text ? (JSON.parse(text) as Array<unknown>) : undefined,
  }
}

export const Route = createFileRoute('/api/vertex-tool-response-turn-wire')({
  server: {
    handlers: {
      POST: async () => {
        const baseUrl = `${LLMOCK_DEFAULT_BASE}/vertex-tool-response-turn`
        const vertexConfig = vertexE2eConfig(baseUrl)

        const nativeVertex = await runCase(
          vertexText(MODEL, vertexConfig),
          'vertex-tool-response-turn-native',
        )

        const legacyVertex = await runCase(
          new GeminiTextAdapter(
            {
              ...vertexConfig,
              vertexai: true,
            },
            MODEL,
          ),
          'vertex-tool-response-turn-legacy',
        )

        return Response.json({
          ok: nativeVertex.ok && legacyVertex.ok,
          nativeVertex,
          legacyVertex,
        })
      },
    },
  },
})
