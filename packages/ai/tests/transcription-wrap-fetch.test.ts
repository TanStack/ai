import { describe, expect, it } from 'vitest'
import { generateTranscription } from '../src/index'
import { collectChunks } from './test-utils'
import type { FetchWrapper, TranscriptionOptions } from '../src'
import type { TranscriptionAdapter } from '../src/activities/generateTranscription/adapter'

function fakeAdapter(seen: Array<TranscriptionOptions>) {
  const adapter: TranscriptionAdapter<'stt-test', object> = {
    kind: 'transcription',
    name: 'fake',
    model: 'stt-test',
    '~types': { providerOptions: {} },
    transcribe: async (call) => {
      seen.push(call)
      return { id: 't1', model: 'stt-test', text: 'hello' }
    },
  }
  return adapter
}

const wrapFetch: FetchWrapper = (next) => next

describe('generateTranscription({ wrapFetch })', () => {
  it('gives the wrapper to the adapter', async () => {
    const seen: Array<TranscriptionOptions> = []
    await generateTranscription({
      threadId: 'thread-1',
      adapter: fakeAdapter(seen),
      audio: 'AAAA',
      wrapFetch,
    })
    expect(seen[0]?.wrapFetch).toBe(wrapFetch)
  })

  it('gives the wrapper to the adapter when it streams', async () => {
    const seen: Array<TranscriptionOptions> = []
    await collectChunks(
      generateTranscription({
        threadId: 'thread-1',
        adapter: fakeAdapter(seen),
        audio: 'AAAA',
        stream: true,
        wrapFetch,
      }),
    )
    expect(seen[0]?.wrapFetch).toBe(wrapFetch)
  })

  it('sets no wrapper when the call has none', async () => {
    const seen: Array<TranscriptionOptions> = []
    await generateTranscription({
      threadId: 'thread-1',
      adapter: fakeAdapter(seen),
      audio: 'AAAA',
    })
    expect(seen[0]).not.toHaveProperty('wrapFetch')
  })
})
