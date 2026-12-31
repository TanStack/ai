import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  aiEventClient,
  dispatchAIDevtoolsEvent,
  emitAIDevtoolsEvent,
  hasAIDevtoolsListeners,
} from '../src/index'
import type { AIDevtoolsEventMap } from '../src/index'

class TestCustomEvent<TDetail = unknown> extends Event {
  readonly detail: TDetail

  constructor(type: string, init?: CustomEventInit<TDetail>) {
    super(type)
    this.detail = init?.detail as TDetail
  }
}

describe('AI devtools event emission', () => {
  const originalWindow = globalThis.window
  const originalCustomEvent = globalThis.CustomEvent

  beforeEach(() => {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: new EventTarget(),
    })
    Object.defineProperty(globalThis, 'CustomEvent', {
      configurable: true,
      value: TestCustomEvent,
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()

    if (originalWindow) {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: originalWindow,
      })
    } else {
      Reflect.deleteProperty(globalThis, 'window')
    }

    if (originalCustomEvent) {
      Object.defineProperty(globalThis, 'CustomEvent', {
        configurable: true,
        value: originalCustomEvent,
      })
    } else {
      Reflect.deleteProperty(globalThis, 'CustomEvent')
    }
  })

  it('shares the event client through a global symbol singleton', () => {
    expect(
      Reflect.get(globalThis, Symbol.for('tanstack.ai.devtools.eventClient')),
    ).toBe(aiEventClient)
  })

  it('routes events through the shared event client (single path, no duplicate DOM dispatch)', () => {
    const eventClientEmit = vi
      .spyOn(aiEventClient, 'emit')
      .mockImplementation(() => undefined)
    const dispatchedEvents: Array<Event> = []

    window.addEventListener('tanstack-dispatch-event', (event) => {
      dispatchedEvents.push(event)
    })

    const payload = {
      eventId: 'event-1',
      timestamp: 1,
      hookId: 'hook-1',
      hookName: 'useChat',
      lifecycle: 'mounted',
    } satisfies AIDevtoolsEventMap['hook:registered']

    emitAIDevtoolsEvent('hook:registered', payload)

    expect(eventClientEmit).toHaveBeenCalledWith('hook:registered', payload)
    expect(eventClientEmit).toHaveBeenCalledTimes(1)
    // emitAIDevtoolsEvent must not double-dispatch to the bus directly; the
    // event client owns transport so on() listeners fire exactly once when a
    // ClientEventBus is running.
    expect(dispatchedEvents).toHaveLength(0)
  })

  it('can dispatch directly to the devtools bus without using the event client', () => {
    const eventClientEmit = vi
      .spyOn(aiEventClient, 'emit')
      .mockImplementation(() => undefined)
    const dispatchedEvents: Array<
      CustomEvent<{
        type: string
        pluginId: string
        payload: AIDevtoolsEventMap['devtools:request-state']
      }>
    > = []

    window.addEventListener('tanstack-dispatch-event', (event) => {
      dispatchedEvents.push(
        event as CustomEvent<{
          type: string
          pluginId: string
          payload: AIDevtoolsEventMap['devtools:request-state']
        }>,
      )
    })

    const payload = {
      eventId: 'event-request-state',
      timestamp: 2,
    } satisfies AIDevtoolsEventMap['devtools:request-state']

    dispatchAIDevtoolsEvent('devtools:request-state', payload)

    expect(eventClientEmit).not.toHaveBeenCalled()
    expect(dispatchedEvents).toHaveLength(1)
    expect(dispatchedEvents[0]?.detail).toEqual({
      type: 'tanstack-ai-devtools:devtools:request-state',
      pluginId: 'tanstack-ai-devtools',
      payload,
    })
  })

  it('tracks active listeners with hasAIDevtoolsListeners and excludes internal subscriptions', () => {
    expect(hasAIDevtoolsListeners()).toBe(false)

    const unsubInternal = aiEventClient.on('devtools:request-state', () => {}, {
      internal: true,
    })
    expect(hasAIDevtoolsListeners()).toBe(false)

    const unsubExternal = aiEventClient.on('hook:registered', () => {})
    const unsubAll = aiEventClient.onAll(() => {})
    const unsubPlugin = aiEventClient.onAllPluginEvents(() => {})
    expect(hasAIDevtoolsListeners()).toBe(true)

    // Unsubscribing twice is idempotent and must not decrement sibling listeners.
    unsubExternal()
    unsubExternal()
    expect(hasAIDevtoolsListeners()).toBe(true)

    unsubAll()
    expect(hasAIDevtoolsListeners()).toBe(true)

    unsubPlugin()
    expect(hasAIDevtoolsListeners()).toBe(false)

    unsubInternal()
    expect(hasAIDevtoolsListeners()).toBe(false)

    const targetKey = '__TANSTACK_EVENT_TARGET__'
    const hadOwnTarget = Object.prototype.hasOwnProperty.call(
      globalThis,
      targetKey,
    )
    const prevTarget = Reflect.get(globalThis, targetKey)
    try {
      Reflect.set(globalThis, targetKey, new EventTarget())
      expect(hasAIDevtoolsListeners()).toBe(true)
    } finally {
      if (hadOwnTarget) {
        Reflect.set(globalThis, targetKey, prevTarget)
      } else {
        Reflect.deleteProperty(globalThis, targetKey)
      }
    }
    expect(hasAIDevtoolsListeners()).toBe(false)
  })
})
