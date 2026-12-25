import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createGoogleGenAI } from '../src/client/index'

const interactions = vi.hoisted(() => ({ create: vi.fn(), get: vi.fn() }))

vi.mock('@google/genai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@google/genai')>()),
  GoogleGenAI: class {
    interactions = interactions
  },
}))

// The SDK uses `httpOptions.timeout` only when the request has no signal.
describe('SDK client: Interactions calls keep httpOptions.timeout', () => {
  beforeEach(() => {
    interactions.create.mockReset().mockResolvedValue({})
    interactions.get.mockReset().mockResolvedValue({})
  })

  function sdkClient(timeout: number) {
    return createGoogleGenAI({
      vertexai: true,
      apiKey: 'test-key',
      httpOptions: { timeout },
    })
  }

  /** Makes both calls and returns the signal that each one gave to the SDK. */
  async function sentSignals(timeout: number, signal?: AbortSignal) {
    const client = sdkClient(timeout)
    const options = signal && { signal }
    await client.interactions.create({ model: 'm', input: 'hi' }, options)
    await client.interactions.get('id', undefined, options)
    const sent: Array<AbortSignal | undefined> = [
      interactions.create.mock.calls[0]?.[1]?.signal,
      interactions.get.mock.calls[0]?.[2]?.signal,
    ]
    return sent
  }

  it('the timeout aborts a request that has a caller signal', async () => {
    const sent = await sentSignals(20, new AbortController().signal)
    for (const signal of sent) {
      await vi.waitFor(() => expect(signal?.aborted).toBe(true))
      expect(signal?.reason).toMatchObject({ name: 'TimeoutError' })
    }
  })

  it('the caller still aborts', async () => {
    const controller = new AbortController()
    const sent = await sentSignals(60_000, controller.signal)
    const reason = new Error('stopped')
    controller.abort(reason)
    for (const signal of sent) expect(signal?.reason).toBe(reason)
  })

  it('a request without a signal keeps the SDK timeout', async () => {
    expect(await sentSignals(20)).toEqual([undefined, undefined])
  })
})
