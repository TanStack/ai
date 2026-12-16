import { describe, expect, it } from 'vitest'
import { findBrowserControl } from '../src/index'
import type { Page } from 'playwright-core'

const VIEWPORT = { width: 800, height: 600 }
const ID = 7
const NAME = 'Save'
const CENTER = { x: 40, y: 30 }
/** Border quad whose center is 40, 30. */
const BORDER = [0, 0, 80, 0, 80, 60, 0, 60]

function button(extra: Record<string, unknown> = {}) {
  return {
    ignored: false,
    role: { value: 'button' },
    name: { value: NAME },
    backendDOMNodeId: ID,
    properties: [],
    ...extra,
  }
}

class FakeSession {
  detached = false
  failDetach = false
  impl = new Map<string, () => unknown>()

  onSend(method: string, impl: () => unknown) {
    this.impl.set(method, impl)
  }

  async send(method: string) {
    const impl = this.impl.get(method)
    if (!impl) throw new Error(`unexpected ${method}`)
    return impl()
  }

  async detach() {
    this.detached = true
    if (this.failDetach) throw new Error('detach failed')
  }
}

function pageOf(
  session: FakeSession | Promise<FakeSession> | undefined,
  viewport: { width: number; height: number } | null = VIEWPORT,
  failSession = false,
): Page {
  return {
    viewportSize: () => viewport,
    context: () => ({
      newCDPSession: async () => {
        if (failSession) throw new Error('no cdp')
        if (!session) throw new Error('no cdp')
        return await session
      },
    }),
  } as unknown as Page
}

function stable(
  session: FakeSession,
  node = button(),
  border = BORDER,
  hit = ID,
) {
  session.onSend('Accessibility.getFullAXTree', () => ({ nodes: [node] }))
  session.onSend('DOM.getBoxModel', () => ({ model: { border } }))
  session.onSend('DOM.getNodeForLocation', () => ({ backendNodeId: hit }))
}

describe('findBrowserControl', () => {
  it('returns the stable center of one enabled control', async () => {
    const session = new FakeSession()
    stable(session)
    expect(
      await findBrowserControl({
        page: pageOf(session),
        role: 'button',
        name: NAME,
      }),
    ).toEqual(CENTER)
    expect(session.detached).toBe(true)
  })

  it('rejects missing viewports and blank names', async () => {
    const session = new FakeSession()
    stable(session)
    expect(
      await findBrowserControl({
        page: pageOf(session, null),
        role: 'button',
        name: NAME,
      }),
    ).toBeUndefined()
    expect(
      await findBrowserControl({
        page: pageOf(session),
        role: 'button',
        name: '   ',
      }),
    ).toBeUndefined()
    expect(session.detached).toBe(false)
  })

  it('returns undefined when Chromium CDP is unavailable', async () => {
    expect(
      await findBrowserControl({
        page: pageOf(undefined, VIEWPORT, true),
        role: 'button',
        name: NAME,
      }),
    ).toBeUndefined()
  })

  it('throws when the call is cancelled before lookup', async () => {
    await expect(
      findBrowserControl({
        page: pageOf(new FakeSession()),
        role: 'button',
        name: NAME,
        signal: AbortSignal.abort(new Error('cancelled')),
      }),
    ).rejects.toThrow('cancelled')
  })

  it('throws when CDP fails after the call is cancelled', async () => {
    let rejectSession: (error: Error) => void = () => {}
    const pending = new Promise<FakeSession>((_, reject) => {
      rejectSession = reject
    })
    const controller = new AbortController()
    const finding = findBrowserControl({
      page: pageOf(pending),
      role: 'button',
      name: NAME,
      signal: controller.signal,
    })
    controller.abort(new Error('cancelled'))
    rejectSession(new Error('no cdp'))
    await expect(finding).rejects.toThrow('cancelled')
  })

  it('ignores ignored, mismatched, and disabled nodes', async () => {
    const session = new FakeSession()
    session.onSend('Accessibility.getFullAXTree', () => ({
      nodes: [
        button({ ignored: true }),
        button({ role: { value: 'link' }, backendDOMNodeId: 2 }),
        button({ name: { value: 'Other' }, backendDOMNodeId: 3 }),
        button({
          backendDOMNodeId: 4,
          properties: [{ name: 'disabled', value: { value: true } }],
        }),
        { ignored: false, backendDOMNodeId: 5 },
      ],
    }))
    expect(
      await findBrowserControl({
        page: pageOf(session),
        role: 'button',
        name: NAME,
      }),
    ).toBeUndefined()
    expect(session.detached).toBe(true)
  })

  it('rejects duplicate names and a missing DOM id', async () => {
    for (const nodes of [
      [button(), button({ backendDOMNodeId: 8 })],
      [button({ backendDOMNodeId: undefined })],
    ]) {
      const session = new FakeSession()
      session.onSend('Accessibility.getFullAXTree', () => ({ nodes }))
      expect(
        await findBrowserControl({
          page: pageOf(session),
          role: 'button',
          name: NAME,
        }),
      ).toBeUndefined()
    }
  })

  it('rejects incomplete box models', async () => {
    const borders = [[], [0], [0, 0], [0, 0, 80, 0], [0, 0, 80, 0, 80]]
    for (const border of borders) {
      const session = new FakeSession()
      session.onSend('Accessibility.getFullAXTree', () => ({
        nodes: [button()],
      }))
      session.onSend('DOM.getBoxModel', () => ({ model: { border } }))
      expect(
        await findBrowserControl({
          page: pageOf(session),
          role: 'button',
          name: NAME,
        }),
      ).toBeUndefined()
    }
  })

  it('rejects a center outside the viewport', async () => {
    const borders = [
      [-40, -40, 0, -40, 0, 0, -40, 0],
      [0, -40, 40, -40, 40, 0, 0, 0],
      [780, 0, 860, 0, 860, 40, 780, 40],
      [0, 580, 40, 580, 40, 660, 0, 660],
    ]
    for (const border of borders) {
      const session = new FakeSession()
      stable(session, button(), border)
      expect(
        await findBrowserControl({
          page: pageOf(session),
          role: 'button',
          name: NAME,
        }),
      ).toBeUndefined()
    }
  })

  it('follows the hit through a nested label to the same button twice', async () => {
    const session = new FakeSession()
    const target = button({ nodeId: 'target' })
    stable(session, target, BORDER, 99)
    let reads = 0
    session.onSend('Accessibility.getPartialAXTree', () => {
      reads++
      return {
        nodes: [
          {
            nodeId: 'text',
            parentId: 'wrapper',
            backendDOMNodeId: 99,
            role: { value: 'strong' },
          },
          { nodeId: 'wrapper', parentId: 'target', role: { value: 'none' } },
          target,
        ],
      }
    })
    expect(
      await findBrowserControl({
        page: pageOf(session),
        role: 'button',
        name: NAME,
      }),
    ).toEqual(CENTER)
    expect(reads).toBe(2)
  })

  it.each([
    ['an overlay', { parentId: 'other' }],
    ['a nested link', { role: { value: 'link' } }],
    [
      'a focusable span',
      { properties: [{ name: 'focusable', value: { value: true } }] },
    ],
    ['a cycle', { parentId: 'hit' }],
  ])('rejects a control covered by %s', async (_, extra) => {
    const session = new FakeSession()
    const target = button({ nodeId: 'target' })
    stable(session, target, BORDER, 99)
    session.onSend('Accessibility.getPartialAXTree', () => ({
      nodes: [
        {
          nodeId: 'hit',
          parentId: 'target',
          backendDOMNodeId: 99,
          role: { value: 'generic' },
          ...extra,
        },
        target,
      ],
    }))
    expect(
      await findBrowserControl({
        page: pageOf(session),
        role: 'button',
        name: NAME,
      }),
    ).toBeUndefined()
  })

  it('rejects a control that moves between checks', async () => {
    const session = new FakeSession()
    let round = 0
    session.onSend('Accessibility.getFullAXTree', () => ({
      nodes: [button()],
    }))
    session.onSend('DOM.getBoxModel', () => {
      round++
      return {
        model: {
          border: round === 1 ? BORDER : [20, 20, 100, 20, 100, 80, 20, 80],
        },
      }
    })
    session.onSend('DOM.getNodeForLocation', () => ({ backendNodeId: ID }))
    expect(
      await findBrowserControl({
        page: pageOf(session),
        role: 'button',
        name: NAME,
      }),
    ).toBeUndefined()
  })

  it('rejects when the second check loses the control', async () => {
    const session = new FakeSession()
    let round = 0
    session.onSend('Accessibility.getFullAXTree', () => {
      round++
      return { nodes: round === 1 ? [button()] : [] }
    })
    session.onSend('DOM.getBoxModel', () => ({ model: { border: BORDER } }))
    session.onSend('DOM.getNodeForLocation', () => ({ backendNodeId: ID }))
    expect(
      await findBrowserControl({
        page: pageOf(session),
        role: 'button',
        name: NAME,
      }),
    ).toBeUndefined()
  })

  it('keeps a control whose disabled flag is false', async () => {
    const session = new FakeSession()
    stable(
      session,
      button({
        properties: [
          { name: 'busy', value: { value: true } },
          { name: 'disabled', value: { value: false } },
        ],
      }),
    )
    expect(
      await findBrowserControl({
        page: pageOf(session),
        role: 'button',
        name: NAME,
      }),
    ).toEqual(CENTER)
  })

  it('throws when a CDP call fails after cancellation', async () => {
    const session = new FakeSession()
    const controller = new AbortController()
    session.onSend('Accessibility.getFullAXTree', () => {
      controller.abort(new Error('cancelled'))
      throw new Error('stopped')
    })
    await expect(
      findBrowserControl({
        page: pageOf(session),
        role: 'button',
        name: NAME,
        signal: controller.signal,
      }),
    ).rejects.toThrow('cancelled')
    expect(session.detached).toBe(true)
  })

  it('returns undefined when a CDP call fails', async () => {
    const session = new FakeSession()
    session.failDetach = true
    session.onSend('Accessibility.getFullAXTree', () => {
      throw new Error('ax failed')
    })
    expect(
      await findBrowserControl({
        page: pageOf(session),
        role: 'button',
        name: NAME,
      }),
    ).toBeUndefined()
    expect(session.detached).toBe(true)
  })
})
