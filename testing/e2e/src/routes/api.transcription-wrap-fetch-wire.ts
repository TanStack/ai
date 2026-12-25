import { createFileRoute } from '@tanstack/react-router'
import { generateTranscription } from '@tanstack/ai'
import { createTranscriptionAdapter } from '@/lib/media-providers'
import { ALL_PROVIDERS } from '@/lib/types'

/**
 * POST /api/transcription-wrap-fetch-wire transcribes one recording with
 * the given provider and a `wrapFetch` that adds a header, so the aimock
 * journal shows whether the header reached the provider.
 */
export const Route = createFileRoute('/api/transcription-wrap-fetch-wire')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        await import('@/lib/llmock-server').then((m) => m.ensureLLMock())
        const body: unknown = await request.json()
        if (typeof body !== 'object' || body === null) {
          return Response.json(
            { error: 'Expected a JSON object' },
            { status: 400 },
          )
        }
        const testId =
          'testId' in body && typeof body.testId === 'string'
            ? body.testId
            : undefined
        const provider =
          'provider' in body
            ? ALL_PROVIDERS.find((name) => name === body.provider)
            : undefined
        if (!provider) {
          return Response.json({ error: 'Unknown provider' }, { status: 400 })
        }
        const { text } = await generateTranscription({
          threadId: 'transcription-wrap-fetch-wire',
          adapter: createTranscriptionAdapter(provider, undefined, testId, {
            // `whisper-1` uses the native aimock route. The default streams
            // through a custom mount that the journal does not record.
            model: 'whisper-1',
          }),
          audio: new Blob([Uint8Array.from([1, 2, 3])], { type: 'audio/mpeg' }),
          wrapFetch: (next) => (input, init) => {
            const headers = new Headers(init?.headers)
            headers.set('x-wrap-fetch', 'e2e-trace')
            return next(input, { ...init, headers })
          },
        })
        return Response.json({ text })
      },
    },
  },
})
