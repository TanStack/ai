import { describe, expect, it } from 'vitest'
import { generateTranscription } from '@tanstack/ai'
import { createOpenaiTranscription } from '../src/adapters/transcription'
import { openaiCompatibleTranscription } from '../src/compatible'
import type { FetchWrapper } from '@tanstack/ai'

/** A wrapper that adds one header, then calls the next fetch. */
const addTraceHeader: FetchWrapper = (next) => (input, init) => {
  const headers = new Headers(init?.headers)
  headers.set('x-trace-id', 'trace-1')
  return next(input, { ...init, headers })
}

const call = {
  audio: new ArrayBuffer(8),
  threadId: 'thread-1',
}

type Send = (
  fetch: typeof globalThis.fetch,
  wrapFetch: FetchWrapper | undefined,
) => Promise<unknown>

const adapters = [
  {
    adapter: 'OpenAI',
    send: (fetch, wrapFetch) =>
      generateTranscription({
        ...call,
        adapter: createOpenaiTranscription('whisper-1', 'test-key', {
          fetch,
          maxRetries: 0,
        }),
        ...(wrapFetch ? { wrapFetch } : {}),
      }),
  },
  {
    adapter: 'OpenAI verbose_json',
    send: (fetch, wrapFetch) =>
      generateTranscription({
        ...call,
        adapter: createOpenaiTranscription('whisper-1', 'test-key', {
          fetch,
          maxRetries: 0,
        }),
        responseFormat: 'verbose_json',
        ...(wrapFetch ? { wrapFetch } : {}),
      }),
  },
  {
    adapter: 'OpenAI streaming',
    send: async (fetch, wrapFetch) => {
      const done = { type: 'transcript.text.done', text: 'hello' }
      const sse: typeof globalThis.fetch = async (input, init) => {
        await fetch(input, init)
        return new Response(`data: ${JSON.stringify(done)}\n\n`, {
          headers: { 'content-type': 'text/event-stream' },
        })
      }
      for await (const _ of generateTranscription({
        ...call,
        adapter: createOpenaiTranscription('gpt-transcribe', 'test-key', {
          fetch: sse,
          maxRetries: 0,
        }),
        stream: true,
        ...(wrapFetch ? { wrapFetch } : {}),
      })) {
        // drain
      }
    },
  },
  {
    adapter: 'OpenAI-compatible',
    send: (fetch, wrapFetch) =>
      generateTranscription({
        ...call,
        adapter: openaiCompatibleTranscription('custom/stt', {
          apiKey: 'test-key',
          baseURL: 'http://localhost:1234/v1',
          fetch,
          maxRetries: 0,
        }),
        ...(wrapFetch ? { wrapFetch } : {}),
      }),
  },
] satisfies Array<{ adapter: string; send: Send }>

/** Runs one transcription. Gives back the headers of each sent request. */
async function sentHeaders(send: Send, wrapFetch?: FetchWrapper) {
  const sent: Array<Headers> = []
  await send(async (input, init) => {
    sent.push(new Request(input, init).headers)
    return Response.json({ text: 'hello' })
  }, wrapFetch)
  return sent
}

describe.each(adapters)('$adapter transcription with wrapFetch', ({ send }) => {
  it('sends the header that the wrapper adds', async () => {
    const sent = await sentHeaders(send, addTraceHeader)
    expect(sent).toHaveLength(1)
    expect(sent[0]?.get('x-trace-id')).toBe('trace-1')
    expect(sent[0]?.get('authorization')).toBe('Bearer test-key')
  })

  it('sends the request unchanged without a wrapper', async () => {
    const sent = await sentHeaders(send)
    expect(sent).toHaveLength(1)
    expect(sent[0]?.has('x-trace-id')).toBe(false)
  })
})
