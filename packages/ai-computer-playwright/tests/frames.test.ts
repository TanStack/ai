import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { watchBrowserFrames } from '../src/index'
import type { Page } from 'playwright-core'

class FakeCdp extends EventEmitter {
  detached = false
  failDetach = false
  sends: Array<[string, unknown?]> = []
  errors = new Map<string, Error>()

  async send(method: string, params?: unknown) {
    this.sends.push([method, params])
    const error = this.errors.get(method)
    if (error) throw error
  }

  async detach() {
    this.detached = true
    if (this.failDetach) throw new Error('detach failed')
  }
}

function pageOf(session: FakeCdp | Promise<FakeCdp>, fail = false) {
  return Object.assign(new EventEmitter(), {
    isClosed: () => false,
    context: () => ({
      newCDPSession: async () => {
        if (fail) throw new Error('no cdp')
        return await session
      },
    }),
  }) as unknown as Page & EventEmitter
}

describe('watchBrowserFrames', () => {
  it('stops when only the page reports closure', async () => {
    const session = new FakeCdp()
    const page = pageOf(session)
    const controller = new AbortController()
    const watching = watchBrowserFrames({
      page,
      signal: controller.signal,
      onFrame: () => {},
    })
    await vi.waitFor(() => expect(session.sends).toHaveLength(1))
    page.emit('close', page)
    controller.abort()
    await expect(watching).rejects.toThrow('Browser frame stream closed')
    expect(page.listenerCount('close')).toBe(0)
    expect(session.detached).toBe(true)
  })

  it('throws when the call is already cancelled', async () => {
    await expect(
      watchBrowserFrames({
        page: pageOf(new FakeCdp()),
        signal: AbortSignal.abort(new Error('cancelled')),
        onFrame: () => {},
      }),
    ).rejects.toThrow('cancelled')
  })

  it('rejects when CDP is unavailable', async () => {
    await expect(
      watchBrowserFrames({
        page: pageOf(new FakeCdp(), true),
        signal: new AbortController().signal,
        onFrame: () => {},
      }),
    ).rejects.toThrow('no cdp')
  })

  it('returns without starting a cast when cancelled during connect', async () => {
    let resolveSession: (session: FakeCdp) => void = () => {}
    const pending = new Promise<FakeCdp>((resolve) => {
      resolveSession = resolve
    })
    const controller = new AbortController()
    const session = new FakeCdp()
    const watching = watchBrowserFrames({
      page: pageOf(pending),
      signal: controller.signal,
      onFrame: () => {},
    })
    controller.abort()
    resolveSession(session)
    await watching
    expect(session.detached).toBe(true)
    expect(session.sends).toEqual([])
  })

  it('delivers PNG frames and stops on abort', async () => {
    const session = new FakeCdp()
    const frames: Array<Uint8Array> = []
    const controller = new AbortController()
    const watching = watchBrowserFrames({
      page: pageOf(session),
      signal: controller.signal,
      onFrame: (png) => frames.push(png),
    })
    await vi.waitFor(() =>
      expect(session.sends[0]?.[0]).toBe('Page.startScreencast'),
    )
    expect(session.sends[0]?.[1]).toEqual({
      format: 'png',
      maxFramesInFlight: 1,
      sendLastFrame: true,
    })
    session.emit('Page.screencastFrame', {
      data: Buffer.from([1, 2, 3]).toString('base64'),
      sessionId: 9,
    })
    await vi.waitFor(() => expect(frames).toHaveLength(1))
    expect([...frames[0]!]).toEqual([1, 2, 3])
    expect(session.sends).toContainEqual([
      'Page.screencastFrameAck',
      { sessionId: 9 },
    ])
    controller.abort()
    session.emit('Page.screencastFrame', {
      data: Buffer.from([4]).toString('base64'),
      sessionId: 10,
    })
    await watching
    expect(frames).toHaveLength(1)
    expect(session.detached).toBe(true)
  })

  it('ignores frames after the stream ends', async () => {
    const session = new FakeCdp()
    const controller = new AbortController()
    const watching = watchBrowserFrames({
      page: pageOf(session),
      signal: controller.signal,
      onFrame: () => {},
    })
    await vi.waitFor(() => expect(session.sends.length).toBeGreaterThan(0))
    controller.abort()
    await watching
    session.emit('Page.screencastFrame', { data: 'AQ==', sessionId: 1 })
    expect(session.detached).toBe(true)
  })

  it('rejects when the screencast cannot start', async () => {
    const session = new FakeCdp()
    session.errors.set('Page.startScreencast', new Error('cast failed'))
    await expect(
      watchBrowserFrames({
        page: pageOf(session),
        signal: new AbortController().signal,
        onFrame: () => {},
      }),
    ).rejects.toThrow('cast failed')
    expect(session.detached).toBe(true)
  })

  it('rejects when the browser closes the stream', async () => {
    const session = new FakeCdp()
    const watching = watchBrowserFrames({
      page: pageOf(session),
      signal: new AbortController().signal,
      onFrame: () => {},
    })
    await vi.waitFor(() => expect(session.sends.length).toBeGreaterThan(0))
    session.emit('close')
    await expect(watching).rejects.toThrow('Browser frame stream closed')
    expect(session.detached).toBe(true)
  })

  it('rejects when onFrame throws', async () => {
    const session = new FakeCdp()
    const watching = watchBrowserFrames({
      page: pageOf(session),
      signal: new AbortController().signal,
      onFrame: () => {
        throw new Error('bad frame')
      },
    })
    await vi.waitFor(() => expect(session.sends.length).toBeGreaterThan(0))
    session.emit('Page.screencastFrame', { data: 'AQ==', sessionId: 1 })
    await expect(watching).rejects.toThrow('bad frame')
  })

  it('rejects when the frame ack fails', async () => {
    const session = new FakeCdp()
    session.errors.set('Page.screencastFrameAck', new Error('ack failed'))
    const watching = watchBrowserFrames({
      page: pageOf(session),
      signal: new AbortController().signal,
      onFrame: () => {},
    })
    await vi.waitFor(() => expect(session.sends.length).toBeGreaterThan(0))
    session.emit('Page.screencastFrame', { data: 'AQ==', sessionId: 1 })
    await expect(watching).rejects.toThrow('ack failed')
  })

  it('detaches even when detach fails', async () => {
    const session = new FakeCdp()
    session.failDetach = true
    const controller = new AbortController()
    const watching = watchBrowserFrames({
      page: pageOf(session),
      signal: controller.signal,
      onFrame: () => {},
    })
    await vi.waitFor(() => expect(session.sends.length).toBeGreaterThan(0))
    controller.abort()
    await watching
    expect(session.detached).toBe(true)
  })
})
