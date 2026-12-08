import { createFileRoute } from '@tanstack/react-router'
import { createAnthropicChat } from '@tanstack/ai-anthropic'
import { createHarnessHost, defineHarness } from '@tanstack/ai-harness'
import { createSessionView } from '@tanstack/ai-harness/view'
import { memoryPersistence } from '@tanstack/ai-persistence'

/**
 * Recovery of an answer that a deploy cut, with `durability.continueCutOff`.
 *
 * The first host streams "Hello wor", then closes with `recoverable: true`
 * while the model call still runs. A second host on the same persistence
 * runs the turn again: it keeps the cut answer, adds the continue note, and
 * the model answers "ld". The route returns the transcript and the messages
 * of a session view of it, as a reloaded page shows them. A custom `fetch`
 * answers with canned streams, so no aimock fixture is needed.
 */

const DUMMY_KEY = 'sk-ant-e2e-test-dummy-key'
const MODEL = 'claude-sonnet-5-5'

const sseOf = (events: Array<Record<string, unknown>>) =>
  events
    .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join('')

const start = (id: string) => [
  {
    type: 'message_start',
    message: {
      id,
      type: 'message',
      role: 'assistant',
      content: [],
      model: MODEL,
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 5, output_tokens: 0 },
    },
  },
  {
    type: 'content_block_start',
    index: 0,
    content_block: { type: 'text', text: '' },
  },
]

const delta = (text: string) => ({
  type: 'content_block_delta',
  index: 0,
  delta: { type: 'text_delta', text },
})

const CONTINUED_REPLY = [
  ...start('msg_harness_continue_recovered_2'),
  delta('ld'),
  { type: 'content_block_stop', index: 0 },
  {
    type: 'message_delta',
    delta: { stop_reason: 'end_turn', stop_sequence: null },
    usage: { output_tokens: 1 },
  },
  { type: 'message_stop' },
]

/** Streams "Hello wor", then keeps the stream open until the call aborts. */
function cutReply(signal: AbortSignal | null | undefined) {
  const encoder = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        encoder.encode(
          sseOf([
            ...start('msg_harness_continue_recovered_1'),
            delta('Hello wor'),
          ]),
        ),
      )
      signal?.addEventListener('abort', () => controller.close(), {
        once: true,
      })
    },
  })
}

const harnessWith = (fetchImpl: typeof fetch) =>
  defineHarness({
    name: 'e2e/harness-continue-recovered',
    adapter: createAnthropicChat(MODEL, DUMMY_KEY, { fetch: fetchImpl }),
    durability: { continueCutOff: true },
  })

const textOf = (content: unknown) =>
  typeof content === 'string' ? content : JSON.stringify(content)

export const Route = createFileRoute('/api/harness-continue-recovered')({
  server: {
    handlers: {
      POST: async () => {
        const threadId = `e2e-harness-continue-recovered-${crypto.randomUUID()}`
        const persistence = memoryPersistence()
        const first = createHarnessHost({ persistence })
        const second = createHarnessHost({ persistence })
        try {
          const cutFetch: typeof fetch = async (input, init) =>
            new Response(cutReply(init?.signal ?? (input as Request).signal), {
              headers: { 'Content-Type': 'text/event-stream' },
            })
          const session = await first.open(harnessWith(cutFetch), {
            threadId,
          })
          const streamed = new Promise<void>((resolve) => {
            session.onEvent('TEXT_MESSAGE_CONTENT', () => resolve())
          })
          void session.send('[harness-continue-recovered] say hello world', {
            inputId: 'in-1',
          })
          await streamed
          // A deploy: the turn stops with no end, for the next host to run.
          await first.close({ recoverable: true })

          const answerFetch: typeof fetch = async () =>
            new Response(sseOf(CONTINUED_REPLY), {
              headers: { 'Content-Type': 'text/event-stream' },
            })
          const reopened = await second.open(harnessWith(answerFetch), {
            threadId,
          })
          const settled = await reopened.settled({ inputId: 'in-1' })
          const transcript = await reopened.transcript()

          const view = createSessionView(reopened)
          await view.ready
          const viewMessages = view.store.get().messages.map((message) => ({
            role: message.role,
            text:
              message.role === 'user'
                ? message.text
                : message.role === 'assistant'
                  ? message.parts
                      .map((part) => (part.type === 'text' ? part.text : ''))
                      .join('')
                  : '',
          }))
          view.dispose()

          return Response.json({
            outcome: settled.outcome,
            transcript: transcript.map((message) => ({
              role: message.role,
              text: textOf(message.content),
              synthetic: message.metadata?.tanstack?.synthetic === true,
            })),
            viewMessages,
          })
        } catch (error) {
          return Response.json({
            error: error instanceof Error ? error.message : String(error),
          })
        } finally {
          await first.close().catch(() => {})
          await second.close()
        }
      },
    },
  },
})
