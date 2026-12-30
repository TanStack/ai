import { createFileRoute } from '@tanstack/react-router'
import { chat, createChatOptions, toolDefinition } from '@tanstack/ai'
import { createMockConverse } from '@/lib/bedrock-converse'
import { z } from 'zod'
import type { ModelMessage } from '@tanstack/ai'

const LLMOCK_DEFAULT_BASE = process.env.LLMOCK_URL || 'http://127.0.0.1:4010'

/** An image with no caption, then a tool call with no text before it. */
const EMPTY_TEXT_HISTORY: Array<ModelMessage> = [
  {
    role: 'user',
    content: [
      { type: 'text', content: '' },
      {
        type: 'image',
        source: { type: 'data', value: 'aGk=', mimeType: 'image/png' },
      },
    ],
  },
  {
    role: 'assistant',
    content: [{ type: 'text', content: '' }],
    toolCalls: [
      {
        id: 'lookup-1',
        type: 'function',
        function: { name: 'lookup', arguments: '{"query":"image"}' },
      },
    ],
  },
  { role: 'tool', toolCallId: 'lookup-1', content: 'found' },
]

export const Route = createFileRoute('/api/bedrock-converse-cache')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const adapter = createMockConverse(
          `${LLMOCK_DEFAULT_BASE}/bedrock-converse-cache`,
        )
        const lookup = toolDefinition({
          name: 'lookup',
          description: 'Looks nothing up.',
          inputSchema: z.object({ query: z.string() }),
          outputSchema: z.string(),
          metadata: { cachePoint: { type: 'default' } },
        }).server(async () => '')

        let text = ''
        let usage: Record<string, unknown> | undefined
        let runError: string | undefined
        try {
          for await (const chunk of chat({
            threadId: 'bedrock-converse-cache',
            ...createChatOptions({ adapter }),
            modelOptions: new URL(request.url).searchParams.has(
              'request-options',
            )
              ? {
                  requestMetadata: {
                    application: 'my-app',
                    environment: 'production',
                  },
                  serviceTier: 'default',
                }
              : undefined,
            systemPrompts: [
              {
                content: 'Stable instructions.',
                metadata: { cachePoint: { type: 'default' } },
              },
            ],
            tools: [lookup],
            messages: [
              ...(new URL(request.url).searchParams.has('empty-text')
                ? EMPTY_TEXT_HISTORY
                : []),
              {
                role: 'user',
                content: [
                  {
                    type: 'text',
                    content: 'go',
                    metadata: { cachePoint: { type: 'default' } },
                  },
                ],
              },
            ],
          })) {
            if (chunk.type === 'TEXT_MESSAGE_CONTENT') text += chunk.delta
            if (chunk.type === 'RUN_FINISHED') {
              usage = chunk.usage as Record<string, unknown> | undefined
            }
            // The adapter reports SDK failures as RUN_ERROR instead of throwing.
            if (chunk.type === 'RUN_ERROR') runError = chunk.message
          }
          if (runError !== undefined) throw new Error(runError)
          return new Response(
            JSON.stringify({ ok: true, observed: JSON.parse(text), usage }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          )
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
