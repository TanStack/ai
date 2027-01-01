import { createFileRoute } from '@tanstack/react-router'
import { chat } from '@tanstack/ai'
import { createGeminiTextInteractions } from '@tanstack/ai-gemini/experimental'
import type { GeminiTextConfig } from '@tanstack/ai-gemini'

// @google/genai 2.23.0 and later have `httpOptions.fetch`. The repo installs
// 2.10.0, whose `HttpOptions` type does not have it yet.
type HttpOptionsWithFetch = NonNullable<GeminiTextConfig['httpOptions']> & {
  fetch: typeof fetch
}

/** `int_call` asks for the tool. `int_answer` answers with text. */
function makeInteractionStream(first: boolean): string {
  const id = first ? 'int_call' : 'int_answer'
  const events = [
    {
      event_type: 'interaction.created',
      interaction: { id, status: 'in_progress' },
    },
    first
      ? {
          event_type: 'step.start',
          index: 0,
          step: {
            type: 'function_call',
            id: 'call_1',
            name: 'getWeather',
            arguments: {},
          },
        }
      : {
          event_type: 'step.delta',
          index: 0,
          delta: { type: 'text', text: 'Sunny' },
        },
    { event_type: 'step.stop', index: 0 },
    {
      event_type: 'interaction.completed',
      interaction: { id, status: first ? 'requires_action' : 'completed' },
    },
  ]
  return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')
}

/**
 * Returns the Gemini Interactions request bodies of a chat call that continues
 * `int_start` and runs one tool. The adapter's `httpOptions.fetch` captures the
 * requests, so nothing reaches the network.
 */
export const Route = createFileRoute(
  '/api/gemini-interactions-tool-result-wire',
)({
  server: {
    handlers: {
      POST: async () => {
        const requestBodies: Array<unknown> = []
        const httpOptions: HttpOptionsWithFetch = {
          baseUrl: 'https://gemini.invalid',
          fetch: async (input, init) => {
            const request =
              input instanceof Request ? input : new Request(input, init)
            requestBodies.push(JSON.parse(await request.text()))
            return new Response(
              makeInteractionStream(requestBodies.length === 1),
              { headers: { 'Content-Type': 'text/event-stream' } },
            )
          },
        }
        try {
          const adapter = createGeminiTextInteractions(
            'gemini-2.5-flash',
            'e2e-key',
            { httpOptions },
          )
          for await (const _chunk of chat({
            threadId: 'gemini-interactions-tool-result-wire',
            adapter,
            messages: [{ role: 'user', content: 'What is the weather?' }],
            modelOptions: { previous_interaction_id: 'int_start' },
            tools: [
              {
                name: 'getWeather',
                description: 'Get the weather',
                execute: () => 'Sunny',
              },
            ],
          })) {
            // drain
          }
          return Response.json({ ok: true, requestBodies })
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
