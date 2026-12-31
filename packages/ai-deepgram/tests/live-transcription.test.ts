import { describe, expect, it, vi } from 'vitest'
import { transcriptionSession } from '@tanstack/ai'
import { fakeWebSocket, recordEvents } from '@tanstack/ai/testing'
import {
  deepgramLiveTranscription,
  type DeepgramLiveTranscriptionProviderOptions,
} from '../src'

async function open(model: 'nova-3' | 'flux-general-en') {
  const ws = fakeWebSocket()
  const opening = transcriptionSession({
    adapter: deepgramLiveTranscription(model, {
      apiKey: 'dg-key',
      WebSocket: ws.WebSocket,
    }),
    audio: { encoding: 'mulaw', sampleRate: 8000 },
    ...(model === 'nova-3' && { language: 'en' }),
    modelOptions: { keyterms: ['TanStack'] },
  })
  const socket = ws.sockets[0]!
  socket.open()
  const session = await opening
  const { events, ended } = recordEvents(session)
  return { socket, session, events, ended }
}

const results = (
  transcript: string,
  isFinal: boolean,
  speechFinal = false,
) => ({
  type: 'Results',
  is_final: isFinal,
  speech_final: speechFinal,
  channel: { alternatives: [{ transcript }] },
})

describe('deepgramLiveTranscription', () => {
  it('streams Nova-3 μ-law audio and maps results', async () => {
    const { socket, session, events, ended } = await open('nova-3')
    const url = new URL(socket.url)
    expect(url.pathname).toBe('/v1/listen')
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      model: 'nova-3',
      encoding: 'mulaw',
      sample_rate: '8000',
      interim_results: 'true',
      language: 'en',
      keyterm: 'TanStack',
    })
    expect(socket.protocols).toEqual(['token', 'dg-key'])

    session.send(new Uint8Array([1, 2, 3]))
    expect(socket.sent[0]).toEqual(new Uint8Array([1, 2, 3]))

    socket.receive(results('hel', false))
    socket.receive(results('hello there', true, true))
    socket.receive({ type: 'UtteranceEnd' }) // already ended by speech_final
    socket.receive(results('', true, true)) // silence: no events

    const closing = session.close()
    expect(socket.json()).toEqual([{ type: 'CloseStream' }])
    socket.serverClose(1000)
    await closing
    await ended
    expect(events).toEqual([
      { type: 'interim', text: 'hel' },
      { type: 'final', text: 'hello there' },
      { type: 'turn-end' },
    ])
  })

  it('maps Flux turn events', async () => {
    const { socket, session, events, ended } = await open('flux-general-en')
    expect(new URL(socket.url).pathname).toBe('/v2/listen')
    socket.receive({ type: 'TurnInfo', event: 'StartOfTurn', transcript: 'I' })
    socket.receive({ type: 'TurnInfo', event: 'Update', transcript: 'I want' })
    socket.receive({
      type: 'TurnInfo',
      event: 'EndOfTurn',
      transcript: 'I want pizza',
    })
    socket.receive({ type: 'Error', description: 'bad audio' })
    socket.serverClose(1011, 'internal')
    await session.close()
    await ended
    expect(events.slice(0, 4)).toEqual([
      { type: 'interim', text: 'I' },
      { type: 'interim', text: 'I want' },
      { type: 'final', text: 'I want pizza' },
      { type: 'turn-end' },
    ])
    expect(
      events.slice(4).map((e) => e.type === 'error' && e.error.message),
    ).toEqual(['bad audio', 'Connection closed with code 1011: internal.'])
  })

  it('rejects a language on Flux', async () => {
    const ws = fakeWebSocket()
    await expect(
      transcriptionSession({
        adapter: deepgramLiveTranscription('flux-general-en', {
          apiKey: 'dg-key',
          WebSocket: ws.WebSocket,
        }),
        audio: { encoding: 'mulaw', sampleRate: 8000 },
        language: 'en',
      }),
    ).rejects.toThrow('Deepgram Flux does not take a language')
    expect(ws.sockets).toHaveLength(0)
  })

  it('rejects invalid numeric options before connecting', async () => {
    const cases: Array<
      [
        'nova-3' | 'flux-general-en',
        DeepgramLiveTranscriptionProviderOptions,
        string,
      ]
    > = [
      ['nova-3', { endpointing: -1 }, 'endpointing must be'],
      ['nova-3', { endpointing: 10.5 }, 'endpointing must be'],
      ['nova-3', { endpointing: Number.NaN }, 'endpointing must be'],
      ['nova-3', { utteranceEndMs: 999 }, 'utteranceEndMs must be'],
      ['nova-3', { utteranceEndMs: 5001 }, 'utteranceEndMs must be'],
      ['nova-3', { utteranceEndMs: Number.NaN }, 'utteranceEndMs must be'],
      ['flux-general-en', { eotThreshold: 0.49 }, 'eotThreshold must be'],
      ['flux-general-en', { eotThreshold: 1.01 }, 'eotThreshold must be'],
      ['flux-general-en', { eotThreshold: Number.NaN }, 'eotThreshold must be'],
      ['flux-general-en', { eotTimeoutMs: 499 }, 'eotTimeoutMs must be'],
      ['flux-general-en', { eotTimeoutMs: 60001 }, 'eotTimeoutMs must be'],
      ['flux-general-en', { eotTimeoutMs: 1500.5 }, 'eotTimeoutMs must be'],
      ['nova-3', { params: { example: Number.NaN } }, 'params.example'],
      [
        'flux-general-en',
        { params: { example: Number.POSITIVE_INFINITY } },
        'params.example',
      ],
    ]
    for (const [model, modelOptions, message] of cases) {
      const ws = fakeWebSocket()
      await expect(
        transcriptionSession({
          adapter: deepgramLiveTranscription(model, {
            apiKey: 'dg-key',
            WebSocket: ws.WebSocket,
          }),
          audio: { encoding: 'mulaw', sampleRate: 8000 },
          modelOptions,
        }),
      ).rejects.toThrow(message)
      expect(ws.sockets).toHaveLength(0)
    }
  })

  it('accepts boundary values and ignores options for the other model family', async () => {
    const cases: Array<
      [
        'nova-3' | 'flux-general-en',
        DeepgramLiveTranscriptionProviderOptions,
        Record<string, string>,
      ]
    > = [
      [
        'nova-3',
        { endpointing: 0, utteranceEndMs: 1000, eotThreshold: -1 },
        { endpointing: '0', utterance_end_ms: '1000' },
      ],
      [
        'nova-3',
        { endpointing: false, utteranceEndMs: 5000 },
        { endpointing: 'false', utterance_end_ms: '5000' },
      ],
      [
        'flux-general-en',
        { eotThreshold: 0.5, eotTimeoutMs: 500, endpointing: -1 },
        { eot_threshold: '0.5', eot_timeout_ms: '500' },
      ],
      [
        'flux-general-en',
        { eotThreshold: 1, eotTimeoutMs: 60000, params: { example: 42 } },
        { eot_threshold: '1', eot_timeout_ms: '60000', example: '42' },
      ],
    ]
    for (const [model, modelOptions, expected] of cases) {
      const ws = fakeWebSocket()
      const opening = transcriptionSession({
        adapter: deepgramLiveTranscription(model, {
          apiKey: 'dg-key',
          WebSocket: ws.WebSocket,
        }),
        audio: { encoding: 'mulaw', sampleRate: 8000 },
        modelOptions,
      })
      const socket = ws.sockets[0]!
      socket.open()
      const session = await opening
      expect(
        Object.fromEntries(new URL(socket.url).searchParams),
      ).toMatchObject(expected)
      const closing = session.close()
      socket.serverClose(1000)
      await closing
    }
  })

  it('sends a KeepAlive on Nova while no audio flows', async () => {
    vi.useFakeTimers()
    try {
      const { socket, session } = await open('nova-3')
      vi.advanceTimersByTime(5000)
      expect(socket.json()).toEqual([{ type: 'KeepAlive' }])
      session.send(new Uint8Array([1]))
      vi.advanceTimersByTime(5000) // audio flowed: no KeepAlive
      expect(socket.json()).toHaveLength(1)
      vi.advanceTimersByTime(5000)
      expect(socket.json()).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })
})
