import { createFileRoute } from '@tanstack/react-router'
import { chat } from '@tanstack/ai'
import { createGeminiTextInteractions } from '@tanstack/ai-gemini/experimental'
import type { GeminiTextConfig } from '@tanstack/ai-gemini'

// @google/genai 2.23.0 and later have `httpOptions.fetch`. The repo installs
// 2.10.0, whose `HttpOptions` type does not have it yet.
type HttpOptionsWithFetch = NonNullable<GeminiTextConfig['httpOptions']> & {
  fetch: typeof fetch
}

function makeInteractionStream(): string {
  const events = [
    {
      event_type: 'interaction.created',
      interaction: { id: 'int_system_prompts', status: 'in_progress' },
    },
    {
      event_type: 'step.delta',
      index: 0,
      delta: { type: 'text', text: 'ok' },
    },
    { event_type: 'step.stop', index: 0 },
    {
      event_type: 'interaction.completed',
      interaction: { id: 'int_system_prompts', status: 'completed' },
    },
  ]
  return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')
}

/**
 * Returns the Gemini Interactions request body for a chat call that mixes
 * string and object-form `systemPrompts`. The adapter's `httpOptions.fetch`
 * captures the request, so nothing reaches the network.
 */
export const Route = createFileRoute(
  '/api/gemini-interactions-system-prompts-wire',
)({
  server: {
    handlers: {
      POST: async () => {
        let requestBody: unknown
        const httpOptions: HttpOptionsWithFetch = {
          baseUrl: 'https://gemini.invalid',
          fetch: async (input, init) => {
            const request =
              input instanceof Request ? input : new Request(input, init)
            requestBody = JSON.parse(await request.text())
            return new Response(makeInteractionStream(), {
              headers: { 'Content-Type': 'text/event-stream' },
            })
          },
        }
        try {
          const adapter = createGeminiTextInteractions(
            'gemini-2.5-flash',
            'e2e-key',
            { httpOptions },
          )
          for await (const _chunk of chat({
            threadId: 'gemini-interactions-system-prompts-wire',
            adapter,
            systemPrompts: ['Be concise.', { content: 'Answer in French.' }],
            messages: [{ role: 'user', content: 'Hi' }],
          })) {
            // drain
          }
          return Response.json({ ok: true, requestBody })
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
