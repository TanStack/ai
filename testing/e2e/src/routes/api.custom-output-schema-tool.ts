import { createFileRoute } from '@tanstack/react-router'
import { chat, toolDefinition } from '@tanstack/ai'
import { z } from 'zod'
import { createTextAdapter } from '@/lib/providers'

/**
 * A server tool with an `outputSchema` that JSON Schema cannot describe
 * (`z.custom()`). Before the fix, `chat()` threw before the first model call.
 * The companion spec checks that the chat completes, the tool runs, and the
 * model gets the tool result. Fixture: `fixtures/custom-output-schema/`.
 */
const lookupRecordTool = toolDefinition({
  name: 'lookup_record',
  description: 'Look up a record by id',
  inputSchema: z.object({ id: z.string() }),
  outputSchema: z.object({
    id: z.custom<`rec_${string}`>(
      (value) => typeof value === 'string' && value.startsWith('rec_'),
    ),
  }),
}).server(({ id }) => ({ id: `rec_${id}` as const }))

/** The same tool with an async validator in its `outputSchema`. */
const lookupRecordAsyncTool = toolDefinition({
  name: 'lookup_record',
  description: 'Look up a record by id',
  inputSchema: z.object({ id: z.string() }),
  outputSchema: z.object({
    id: z.string().refine(async (value) => value.startsWith('rec_')),
  }),
}).server(({ id }) => ({ id: `rec_${id}` }))

export const Route = createFileRoute('/api/custom-output-schema-tool')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const params = new URL(request.url).searchParams
        const testId = params.get('testId') ?? undefined
        const tool = params.has('async')
          ? lookupRecordAsyncTool
          : lookupRecordTool
        const text: Array<string> = []
        const toolResults: Array<string> = []

        try {
          for await (const chunk of chat({
            threadId: 'custom-output-schema-tool',
            ...createTextAdapter('openai', undefined, undefined, testId),
            messages: [
              {
                role: 'user',
                content: '[custom-output-schema] look up record 7',
              },
            ],
            tools: [tool],
          })) {
            if (chunk.type === 'TEXT_MESSAGE_CONTENT') text.push(chunk.delta)
            if (chunk.type === 'TOOL_CALL_RESULT') {
              toolResults.push(JSON.stringify(chunk.content))
            }
          }
        } catch (error) {
          return Response.json({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          })
        }

        return Response.json({ ok: true, text: text.join(''), toolResults })
      },
    },
  },
})
