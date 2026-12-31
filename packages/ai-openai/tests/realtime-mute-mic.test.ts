import { afterEach, describe, expect, it, vi } from 'vitest'
import { openaiRealtime } from '../src/realtime/adapter'
import type { RealtimeToken } from '@tanstack/ai'

const token: RealtimeToken = {
  provider: 'openai',
  token: 'ek_test',
  expiresAt: Date.now() + 60_000,
  config: { model: 'gpt-realtime-2.1' },
}

/** Connects with fake WebRTC globals and returns a way to send server events. */
async function connect(autoCapture?: boolean) {
  const channel: {
    readyState: string
    close: () => void
    send: () => void
    onopen?: () => void
    onmessage?: (event: { data: string }) => void
  } = { readyState: 'connecting', close: vi.fn(), send: vi.fn() }
  const sender = { replaceTrack: vi.fn(async () => {}) }
  const pc = {
    createDataChannel: () => channel,
    addTrack: vi.fn(),
    addTransceiver: vi.fn(() => ({ sender })),
    createOffer: async () => ({ type: 'offer', sdp: 'v=0' }),
    setLocalDescription: async () => {},
    setRemoteDescription: async () => {},
    close: vi.fn(),
  }
  vi.stubGlobal(
    'RTCPeerConnection',
    vi.fn(function RTCPeerConnection() {
      return pc
    }),
  )
  vi.stubGlobal(
    'AudioContext',
    vi.fn(function AudioContext() {
      return {
        state: 'running',
        createAnalyser: () => ({ connect: vi.fn() }),
        createMediaStreamSource: () => ({ connect: vi.fn() }),
        close: vi.fn(async () => {}),
      }
    }),
  )
  vi.stubGlobal('fetch', async () => new Response('v=0', { status: 200 }))
  const track = { kind: 'audio', enabled: true, stop: vi.fn() }
  const stream = { getAudioTracks: () => [track], getTracks: () => [track] }
  const getUserMedia = vi.fn(async () => stream)
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })

  const pending = openaiRealtime({ muteMicWhileSpeaking: true }).connect(
    token,
    undefined,
    { autoCapture },
  )
  await vi.waitFor(() => expect(channel.onopen).toBeTypeOf('function'))
  channel.readyState = 'open'
  channel.onopen?.()
  const connection = await pending
  const serverEvent = (type: string) =>
    channel.onmessage?.({ data: JSON.stringify({ type }) })
  return { connection, serverEvent, track, getUserMedia }
}

describe('openaiRealtime muteMicWhileSpeaking', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('mutes while assistant audio plays and unmutes when it stops', async () => {
    const { serverEvent, track } = await connect()

    serverEvent('output_audio_buffer.started')
    expect(track.enabled).toBe(false)
    serverEvent('output_audio_buffer.stopped')
    expect(track.enabled).toBe(true)
  })

  it('unmutes when the audio is cleared by an interruption', async () => {
    const { serverEvent, track } = await connect()

    serverEvent('output_audio_buffer.started')
    serverEvent('output_audio_buffer.cleared')
    expect(track.enabled).toBe(true)
  })

  it('keeps the mic off after the audio when the app stopped capture', async () => {
    const { connection, serverEvent, track } = await connect()

    serverEvent('output_audio_buffer.started')
    connection.stopAudioCapture()
    serverEvent('output_audio_buffer.stopped')
    expect(track.enabled).toBe(false)
  })

  it('keeps the mic muted when the app starts capture during the audio', async () => {
    const { connection, serverEvent, track } = await connect()
    connection.stopAudioCapture()

    serverEvent('output_audio_buffer.started')
    await connection.startAudioCapture()
    expect(track.enabled).toBe(false)
    serverEvent('output_audio_buffer.stopped')
    expect(track.enabled).toBe(true)
  })

  it('does not ask for the microphone with autoCapture false', async () => {
    const { serverEvent, getUserMedia } = await connect(false)

    serverEvent('output_audio_buffer.started')
    serverEvent('output_audio_buffer.stopped')
    await Promise.resolve()
    expect(getUserMedia).not.toHaveBeenCalled()
  })
})
