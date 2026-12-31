import { describe, expect, it } from 'vitest'
import { generateTranscription } from '@tanstack/ai'
import { createOpenRouterTranscription } from '../src/adapters/transcription'
import type { FetchWrapper } from '@tanstack/ai'

/** A wrapper that adds one header, then calls the next fetch. */
const addTraceHeader: FetchWrapper = (next) => (input, init) => {
  const headers = new Headers(init?.headers)
  headers.set('x-trace-id', 'trace-1')
  return next(input, { ...init, headers })
}

/** Runs one transcription. Gives back the headers of each sent request. */
async function sentHeaders(wrapFetch?: FetchWrapper) {
  const sent: Array<Headers> = []
  await generateTranscription({
    adapter: createOpenRouterTranscription('openai/whisper-1', 'test-key', {
      serverURL: 'https://example.com/v1',
      retryConfig: { strategy: 'none' },
      httpClient: {
        request: async (request) => {
          sent.push(request.headers)
          return Response.json({ text: 'hello' })
        },
      },
    }),
    audio: 'data:audio/wav;base64,AQID',
    threadId: 'thread-1',
    ...(wrapFetch ? { wrapFetch } : {}),
  })
  return sent
}

describe('OpenRouter transcription with wrapFetch', () => {
  it('sends the header that the wrapper adds', async () => {
    const sent = await sentHeaders(addTraceHeader)
    expect(sent).toHaveLength(1)
    expect(sent[0]?.get('x-trace-id')).toBe('trace-1')
    expect(sent[0]?.get('authorization')).toBe('Bearer test-key')
  })

  it('sends the request unchanged without a wrapper', async () => {
    const sent = await sentHeaders()
    expect(sent).toHaveLength(1)
    expect(sent[0]?.has('x-trace-id')).toBe(false)
  })
})
