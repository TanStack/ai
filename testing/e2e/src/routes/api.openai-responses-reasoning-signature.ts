import { createFileRoute } from '@tanstack/react-router'
import { EventType, StreamProcessor, chat } from '@tanstack/ai'
import { createAzureOpenaiText } from '@tanstack/ai-openai'

const DUMMY_KEY = 'azure-e2e-test-dummy-key'

type Scenario = 'late-ciphertext' | 'already-encrypted'

function makeEventStream(events: Array<unknown>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`))
      }
      controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      controller.close()
    },
  })
}

function makeReasoningStream(scenario: Scenario): ReadableStream<Uint8Array> {
  const responseId = `resp_${scenario}`
  const reasoningId = `rs_${scenario}`
  const encryptedContent = `enc_${scenario}`
  const summaryText = 'Evaluating the request.'

  return makeEventStream([
    {
      type: 'response.created',
      response: {
        id: responseId,
        object: 'response',
        model: 'gpt-5.2',
        status: 'in_progress',
        output: [],
      },
    },
    {
      type: 'response.output_item.added',
      response_id: responseId,
      output_index: 0,
      item: {
        type: 'reasoning',
        id: reasoningId,
        summary: [],
      },
    },
    {
      type: 'response.reasoning_summary_text.delta',
      response_id: responseId,
      item_id: reasoningId,
      output_index: 0,
      summary_index: 0,
      delta: summaryText,
    },
    {
      type: 'response.output_item.done',
      response_id: responseId,
      output_index: 0,
      item: {
        type: 'reasoning',
        id: reasoningId,
        ...(scenario === 'already-encrypted'
          ? { encrypted_content: encryptedContent }
          : {}),
        summary: [{ type: 'summary_text', text: summaryText }],
      },
    },
    {
      type: 'response.output_text.delta',
      response_id: responseId,
      item_id: 'msg_1',
      output_index: 1,
      content_index: 0,
      delta: 'Hello.',
    },
    {
      type: 'response.completed',
      response: {
        id: responseId,
        object: 'response',
        model: 'gpt-5.2',
        status: 'completed',
        output: [
          {
            type: 'reasoning',
            id: reasoningId,
            encrypted_content: encryptedContent,
            summary: [{ type: 'summary_text', text: summaryText }],
          },
          {
            type: 'message',
            id: 'msg_1',
            role: 'assistant',
            status: 'completed',
            content: [{ type: 'output_text', text: 'Hello.', annotations: [] }],
          },
        ],
        usage: { input_tokens: 5, output_tokens: 4, total_tokens: 9 },
      },
    },
  ])
}

export const Route = createFileRoute(
  '/api/openai-responses-reasoning-signature',
)({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const body = (await request.json().catch(() => ({}))) as {
          scenario?: Scenario
        }
        const scenario: Scenario =
          body.scenario === 'already-encrypted'
            ? 'already-encrypted'
            : 'late-ciphertext'

        const adapter = createAzureOpenaiText('gpt-5.2', DUMMY_KEY, {
          baseURL: 'https://example.invalid/openai/v1',
          deploymentName: 'e2e-deployment',
          fetch: async () =>
            new Response(makeReasoningStream(scenario), {
              status: 200,
              headers: { 'Content-Type': 'text/event-stream' },
            }),
        })

        const reasoningMessageIds: Array<string> = []
        const encryptedEvents: Array<{
          entityId: string
          encryptedValue: string
        }> = []
        const processor = new StreamProcessor()

        for await (const chunk of chat({
          threadId: `openai-responses-reasoning-${scenario}`,
          adapter,
          messages: [{ role: 'user', content: 'Say hello' }],
          stream: true,
        })) {
          processor.processChunk(chunk)
          if (chunk.type === EventType.REASONING_MESSAGE_START) {
            reasoningMessageIds.push(chunk.messageId)
          }
          if (chunk.type === EventType.REASONING_ENCRYPTED_VALUE) {
            encryptedEvents.push({
              entityId: chunk.entityId,
              encryptedValue: chunk.encryptedValue,
            })
          }
        }

        const thinkingParts = processor
          .getMessages()
          .flatMap((msg) => msg.parts)
          .filter((part) => part.type === 'thinking')
          .map((part) => ({
            content: part.content,
            signature: part.signature,
          }))

        return Response.json({
          reasoningMessageIds,
          encryptedEvents,
          thinkingParts,
        })
      },
    },
  },
})
