import { describe, expect, it } from 'vitest'
import { generateTranscription } from '@tanstack/ai'
import { createCloudflareTranscription } from '../src/adapters/transcription'
import type { FetchWrapper } from '@tanstack/ai'

/** A wrapper that adds one header, then calls the next fetch. */
const addTraceHeader: FetchWrapper = (next) => (input, init) => {
  const headers = new Headers(init?.headers)
  headers.set('x-trace-id', 'trace-1')
  return next(input, { ...init, headers })
}

/** A fetch that keeps the headers of each sent request. */
function recordingFetch(sent: Array<Headers>): typeof fetch {
  return async (input, init) => {
    sent.push(new Request(input, init).headers)
    return Response.json({ success: true, result: { text: 'hello' } })
  }
}

/** Runs one transcription. Gives back the headers of each sent request. */
async function sentHeaders(wrapFetch?: FetchWrapper) {
  const sent: Array<Headers> = []
  await generateTranscription({
    adapter: createCloudflareTranscription(
      '@cf/openai/whisper-large-v3-turbo',
      {
        accountId: 'test-account',
        apiKey: 'test-key',
        fetch: recordingFetch(sent),
      },
    ),
    audio: new ArrayBuffer(8),
    threadId: 'thread-1',
    ...(wrapFetch ? { wrapFetch } : {}),
  })
  return sent
}

describe('cloudflare REST transcription with wrapFetch', () => {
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
