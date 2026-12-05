import { createFileRoute } from '@tanstack/react-router'
import { chat } from '@tanstack/ai'
import { createOpenaiChat } from '@tanstack/ai-openai'
import { z } from 'zod'

const DUMMY_KEY = 'sk-e2e-test-dummy-key'
const FINAL_TEXT = 'Recovered from response.completed'

interface DelayedBody {
  close?: () => void
  cancelled: boolean
}

function makeCompletionOnlyResponsesStream(
  missingStructuredTerminal = false,
  delayedBody?: DelayedBody,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  const responseId = 'resp_completion_only'
  const events: Array<Record<string, unknown>> = [
    {
      type: 'response.created',
      response: {
        id: responseId,
        object: 'response',
        status: 'in_progress',
        model: 'gpt-5.2',
        output: [],
      },
    },
    {
      type: 'response.content_part.added',
      response_id: responseId,
      item_id: 'msg_completion_only',
      output_index: 0,
      content_index: 0,
      part: { type: 'output_text', text: '' },
    },
    {
      type: 'response.completed',
      response: {
        id: responseId,
        object: 'response',
        status: 'completed',
        model: 'gpt-5.2',
        output: [
          {
            id: 'msg_completion_only',
            type: 'message',
            role: 'assistant',
            status: 'completed',
            content: [
              { type: 'output_text', text: FINAL_TEXT, annotations: [] },
            ],
          },
        ],
        usage: {
          input_tokens: 5,
          output_tokens: 4,
          total_tokens: 9,
        },
      },
    },
  ]
  if (missingStructuredTerminal) {
    events.splice(1, 2, {
      type: 'response.output_text.delta',
      delta: '{"answer":"partial"}',
    })
  }

  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`))
      }
      controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      if (delayedBody) {
        delayedBody.close = () => {
          if (!delayedBody.cancelled) controller.close()
        }
        return
      }
      controller.close()
    },
    cancel() {
      if (delayedBody) delayedBody.cancelled = true
    },
  })
}

export const Route = createFileRoute('/api/openai-completed-response-text')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const scenario = new URL(request.url).searchParams.get('scenario')
        const missingStructuredTerminal =
          scenario === 'structured-missing-terminal'
        const delayedBody: DelayedBody | undefined =
          scenario === 'delayed-close' ? { cancelled: false } : undefined
        const adapter = createOpenaiChat('gpt-5.2', DUMMY_KEY, {
          fetch: async () =>
            new Response(
              makeCompletionOnlyResponsesStream(
                missingStructuredTerminal,
                delayedBody,
              ),
              {
                status: 200,
                headers: { 'Content-Type': 'text/event-stream' },
              },
            ),
        })

        if (missingStructuredTerminal) {
          let text = ''
          let errorCode: string | undefined
          let completed = false
          const events: Array<string> = []
          for await (const chunk of chat({
            threadId: 'openai-completed-response-text',
            adapter,
            messages: [{ role: 'user', content: 'Extract an answer' }],
            outputSchema: z.object({ answer: z.string() }),
            stream: true,
          })) {
            events.push(chunk.type)
            if (chunk.type === 'TEXT_MESSAGE_CONTENT') text += chunk.delta
            if (chunk.type === 'RUN_ERROR') errorCode = chunk.code
            if (
              chunk.type === 'CUSTOM' &&
              chunk.name === 'structured-output.complete'
            ) {
              completed = true
            }
          }
          return Response.json({ events, text, errorCode, completed })
        }

        const { text } = await chat({
          threadId: 'openai-completed-response-text',
          adapter,
          messages: [
            {
              role: 'user',
              content: '[completed-response-text] answer carefully',
            },
          ],
          stream: false,
        })

        delayedBody?.close?.()
        return Response.json(
          delayedBody ? { text, cancelled: delayedBody.cancelled } : { text },
        )
      },
    },
  },
})
