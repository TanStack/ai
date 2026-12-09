import { createFileRoute } from '@tanstack/react-router'
import { chat, createChatOptions } from '@tanstack/ai'
import { createOpenaiChat } from '@tanstack/ai-openai'

const DUMMY_KEY = 'sk-e2e-test-dummy-key'

const outputSchema = {
  type: 'object',
  properties: { operations: { type: 'string' } },
  required: ['operations'],
  additionalProperties: false,
}

/** GPT-5.x sends a commentary message, then the final answer message. */
const items = [
  { id: 'msg_commentary', phase: 'commentary', text: '{"operations":"[]"}' },
  { id: 'msg_answer', phase: 'final_answer', text: '{"operations":"done"}' },
].map(({ id, phase, text }) => ({
  id,
  type: 'message',
  role: 'assistant',
  status: 'completed',
  phase,
  content: [{ type: 'output_text', text, annotations: [] }],
}))

function answerStream(): Response {
  const events = [
    ...items.flatMap((item, output_index) => [
      {
        type: 'response.output_item.added',
        output_index,
        item: { ...item, status: 'in_progress', content: [] },
      },
      {
        type: 'response.output_text.delta',
        item_id: item.id,
        output_index,
        content_index: 0,
        delta: item.content[0]!.text,
      },
      { type: 'response.output_item.done', output_index, item },
    ]),
    {
      type: 'response.completed',
      response: {
        id: 'resp_commentary',
        object: 'response',
        status: 'completed',
        output: items,
        usage: { input_tokens: 5, output_tokens: 10, total_tokens: 15 },
      },
    },
  ]
  return new Response(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''),
    { headers: { 'Content-Type': 'text/event-stream' } },
  )
}

/**
 * Sends one response with a commentary message and a final answer message
 * to `chat()`, first with an `outputSchema`, then with no `outputSchema`.
 * The route returns the structured result and the text of normal chat.
 */
export const Route = createFileRoute(
  '/api/responses-commentary-structured-output',
)({
  server: {
    handlers: {
      POST: async () => {
        try {
          const fetch: typeof globalThis.fetch = async (input, init) => {
            const request =
              input instanceof Request ? input : new Request(input, init)
            const body = JSON.parse(await request.text()) as {
              stream?: boolean
            }
            if (body.stream) return answerStream()
            return Response.json({
              id: 'resp_commentary',
              object: 'response',
              status: 'completed',
              output: items,
            })
          }
          const adapter = createOpenaiChat('gpt-5.4-mini', DUMMY_KEY, {
            fetch,
          })
          const messages = [{ role: 'user' as const, content: 'Plan it' }]

          const structured = await chat({
            threadId: 'responses-commentary-structured-output',
            ...createChatOptions({ adapter }),
            messages,
            outputSchema,
          })

          let text = ''
          for await (const chunk of chat({
            threadId: 'responses-commentary-structured-output',
            ...createChatOptions({ adapter }),
            messages,
            stream: true,
          })) {
            if (chunk.type === 'TEXT_MESSAGE_CONTENT') text += chunk.delta
          }

          return Response.json({ ok: true, structured, text })
        } catch (error) {
          return Response.json({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          })
        }
      },
    },
  },
})
