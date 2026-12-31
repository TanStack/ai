import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GeminiLiveClient } from '../src/realtime/client'

const sent: Array<string> = []

/** Fake socket that opens at once and records what the client sends. */
class FakeWebSocket {
  static readonly OPEN = 1
  readyState = FakeWebSocket.OPEN
  onopen: (() => void) | null = null
  constructor() {
    queueMicrotask(() => this.onopen?.())
  }
  send(data: string) {
    sent.push(data)
  }
  close() {}
}

async function sentTemperature(config: { temperature?: number }) {
  const client = new GeminiLiveClient('tok', 'gemini-3.8-live')
  await client.connect()
  await client.updateSession(config)
  expect(sent).toHaveLength(1)
  return JSON.parse(sent[0]!).setup.generationConfig.temperature
}

describe('GeminiLiveClient session temperature', () => {
  beforeEach(() => {
    sent.length = 0
    vi.stubGlobal('WebSocket', FakeWebSocket)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('sends a temperature of 0', async () => {
    expect(await sentTemperature({ temperature: 0 })).toBe(0)
  })

  it('keeps the default temperature when none is set', async () => {
    expect(await sentTemperature({})).toBe(1)
  })
})
