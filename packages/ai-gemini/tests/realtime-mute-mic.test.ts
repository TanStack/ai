import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { geminiRealtime } from '../src/realtime/adapter'
import type { LiveResponse } from '../src/realtime/client'
import type { RealtimeToken } from '@tanstack/ai'

// Fake socket client. The test drives it with server responses.
const clients: Array<{ onReceiveResponse?: (r: LiveResponse) => void }> = []
vi.mock('../src/realtime/client', () => ({
  GeminiLiveClient: class {
    isSetupComplete = true
    onReceiveResponse?: (r: LiveResponse) => void
    constructor() {
      clients.push(this)
    }
    async connect() {}
    disconnect() {}
    sendAudioMessage() {}
  },
}))

const token: RealtimeToken = {
  provider: 'gemini',
  token: 'tok',
  expiresAt: Date.now() + 60_000,
  config: {},
}

type FakePort = {
  postMessage: ReturnType<typeof vi.fn>
  onmessage: ((event: { data: unknown }) => void) | null
  close: () => void
}

let track: { enabled: boolean; stop: () => void; getSettings: () => object }
let playbackPort: FakePort
let playbackErrors: Array<Error>
let playerContext: { state: string; resume: ReturnType<typeof vi.fn> }

/** Fake browser audio globals, so the real AudioStreamer and AudioPlayer run. */
function stubBrowserAudio() {
  track = { enabled: true, stop: vi.fn(), getSettings: () => ({}) }
  const stream = {
    getAudioTracks: () => [track],
    getTracks: () => [track],
  }
  const node = () => ({ connect: vi.fn(), disconnect: vi.fn() })
  vi.stubGlobal('navigator', {
    mediaDevices: { getUserMedia: async () => stream },
  })
  vi.stubGlobal(
    'AudioContext',
    vi.fn(function AudioContext(options?: { sampleRate?: number }) {
      const ctx = {
        state: 'running',
        destination: {},
        audioWorklet: { addModule: async () => {} },
        createGain: () => ({ ...node(), gain: { value: 1 } }),
        createAnalyser: node,
        createMediaStreamSource: node,
        close: async () => {},
        resume: vi.fn(async () => {}),
      }
      if (options?.sampleRate === 24000) playerContext = ctx
      return ctx
    }),
  )
  vi.stubGlobal(
    'AudioWorkletNode',
    vi.fn(function AudioWorkletNode(_context: unknown, name: string) {
      const port: FakePort = {
        postMessage: vi.fn(),
        onmessage: null,
        close() {},
      }
      if (name === 'pcm-processor') playbackPort = port
      return { ...node(), port }
    }),
  )
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:worklet')
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
}

function postedPlaybackChunks() {
  return playbackPort.postMessage.mock.calls.filter(
    (call) => call[0] instanceof Float32Array,
  ).length
}

async function connect() {
  const connection = await geminiRealtime({
    muteMicWhileSpeaking: true,
  }).connect(token)
  const client = clients.at(-1)!
  playbackErrors = []
  connection.on('error', ({ error }) => playbackErrors.push(error))
  return {
    connection,
    audio() {
      client.onReceiveResponse?.({
        type: 'audio',
        data: { audioData: 'AAA=', transcript: '' },
      } as LiveResponse)
    },
    turnComplete() {
      client.onReceiveResponse?.({
        type: 'turn_complete',
        data: '',
      } as LiveResponse)
    },
    interrupted() {
      client.onReceiveResponse?.({
        type: 'interrupted',
        data: '',
      } as LiveResponse)
    },
    setupComplete() {
      client.onReceiveResponse?.({
        type: 'setup_complete',
        data: '',
      } as LiveResponse)
    },
    /** The playback worklet reports that every posted chunk has played. */
    drained() {
      playbackPort.onmessage?.({
        data: { type: 'drained', received: postedPlaybackChunks() },
      })
    },
  }
}

describe('geminiRealtime muteMicWhileSpeaking', () => {
  beforeEach(stubBrowserAudio)
  afterEach(() => {
    expect(playbackErrors ?? []).toEqual([])
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('stays muted until the turn is complete and the audio has played', async () => {
    const s = await connect()

    s.audio()
    expect(track.enabled).toBe(false)
    s.turnComplete()
    expect(track.enabled).toBe(false)
    s.drained()
    expect(track.enabled).toBe(true)
  })

  it('stays muted when playback drains before the turn is complete', async () => {
    const s = await connect()

    s.audio()
    s.drained()
    expect(track.enabled).toBe(false)
    s.turnComplete()
    expect(track.enabled).toBe(true)
  })

  it('keeps the mic off after the turn when the app stopped capture', async () => {
    const s = await connect()

    s.audio()
    s.connection.stopAudioCapture()
    s.turnComplete()
    s.drained()
    expect(track.enabled).toBe(false)
  })

  it('unmutes on interrupted without a turn_complete', async () => {
    const s = await connect()

    s.audio()
    s.interrupted()
    expect(track.enabled).toBe(true)
  })

  it('unmutes on interrupt()', async () => {
    const s = await connect()

    s.audio()
    s.connection.interrupt()
    expect(track.enabled).toBe(true)
  })

  it('unmutes after a session restart once playback drains', async () => {
    const s = await connect()

    s.audio()
    s.setupComplete()
    expect(track.enabled).toBe(false)
    s.drained()
    expect(track.enabled).toBe(true)
  })

  it('unmutes the next turn after interrupt skips an in-flight play', async () => {
    const s = await connect()
    let releaseResume!: () => void
    const resumeGate = new Promise<void>((resolve) => {
      releaseResume = resolve
    })
    playerContext.state = 'suspended'
    playerContext.resume.mockImplementation(async () => {
      await resumeGate
      playerContext.state = 'running'
    })

    s.audio()
    s.connection.interrupt()
    releaseResume()
    await playerContext.resume.mock.results[0]?.value
    await Promise.resolve()

    s.audio()
    expect(track.enabled).toBe(false)
    s.turnComplete()
    expect(track.enabled).toBe(false)
    s.drained()
    expect(track.enabled).toBe(true)
  })
})
