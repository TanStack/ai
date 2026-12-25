import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { EventType, toolDefinition } from '@tanstack/ai'
import type { StreamChunk } from '@tanstack/ai'
import { memoryPersistence } from '@tanstack/ai-persistence'
import {
  AccessDeniedError,
  createHarnessHost,
  defineCommand,
  defineHarness,
  definePlugin,
  membersOnly,
} from '../src'
import { createHarnessClient } from '../src/client'
import { createHarnessHandler, handleHarnessSocket } from '../src/server'
import { hostCountsOf } from '../src/host'
import { createSessionView } from '../src/view'
import { fakeSocket, mockAdapter, readSse, text, toolCall } from './helpers'
import type { HarnessHostOptions, HarnessUser, SessionEvent } from '../src'

/**
 * `vi.waitFor` with more time: CI runs these tests slower, for example under
 * coverage, and a poll costs nothing when the check passes early.
 */
const waitFor = <T>(check: () => T | Promise<T>) =>
  vi.waitFor(check, { timeout: 5_000 })

const BASE = 'http://x/api/harness'
const THREAD = 't1'

/**
 * A plugin like the MCP plugin: its setup would start a stdio server. It
 * counts its setups, and saves how many it saw as its plugin state.
 */
function stdioLikePlugin() {
  const setups = { count: 0 }
  const plugin = definePlugin({
    name: 'test/stdio-like',
    setup: async (ctx) => {
      setups.count += 1
      await ctx
        .state({ mounts: 0 })
        .update((saved) => ({ mounts: saved.mounts + 1 }))
      return {}
    },
  })
  return { plugin, setups }
}

/**
 * A host whose sessions close at once when no handle holds them, and a
 * harness with the stdio-like plugin. `writes()` counts the index and
 * metadata writes since the last `reset()`.
 */
function setup(options: Pick<HarnessHostOptions, 'access'> = {}) {
  const persistence = memoryPersistence()
  const { plugin, setups } = stdioLikePlugin()
  const { adapter } = mockAdapter(() => text('Hello back.'))
  const harness = defineHarness({
    name: 'test/observe',
    adapter,
    plugins: () => [plugin],
  })
  const host = createHarnessHost({
    persistence,
    log: { bufferStreamWriteMs: 0 },
    lifecycle: { closeIdleSessionsAfterMs: 0 },
    ...options,
  })
  const { sessions, metadata } = persistence.stores
  const spies = [
    vi.spyOn(sessions, 'upsertIf'),
    vi.spyOn(metadata, 'set'),
    vi.spyOn(metadata, 'setIf'),
    vi.spyOn(metadata, 'delete'),
  ]
  const writes = () =>
    spies.reduce((total, spy) => total + spy.mock.calls.length, 0)
  /** Open the thread, run one turn, and close the handle: the session closes. */
  const seed = async (user?: HarnessUser) => {
    const session = await host.open(harness, {
      threadId: THREAD,
      ...(user ? { user } : {}),
    })
    await session.send('Hello.')
    await session.close()
  }
  const reset = () => {
    setups.count = 0
    for (const spy of spies) spy.mockClear()
  }
  const isOpen = () => host.isOpen(harness, { threadId: THREAD })
  return { host, harness, persistence, setups, writes, seed, reset, isOpen }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('host.observe of an idle thread', () => {
  it('reads an idle thread with no plugin setup and no store write', async () => {
    const { host, harness, setups, writes, seed, reset, isOpen } = setup()
    await seed()
    reset()

    const view = await host.observe(harness, { threadId: THREAD })
    const transcript = await view.transcript()
    const snapshot = await view.snapshot()
    const entry = await view.indexEntry()

    expect(transcript.map((message) => message.content)).toEqual([
      'Hello.',
      'Hello back.',
    ])
    // The saved plugin state, read with no setup.
    expect(snapshot).toMatchObject({
      threadId: THREAD,
      status: 'idle',
      activeOperations: [],
      pendingWaits: [],
      plugins: { 'test/stdio-like': { mounts: 1 } },
    })
    expect(entry?.harness).toBe('test/observe')
    expect(setups.count).toBe(0)
    expect(writes()).toBe(0)
    expect(isOpen()).toBe(false)
    await host.close()
  })
})

describe('host.observe settled', () => {
  it('reads how an input ended, and waits for one that did not end yet, with no plugin setup', async () => {
    const { host, harness, setups, reset, isOpen } = setup()
    const owner = await host.open(harness, { threadId: THREAD })
    await owner.send('Hello.', { inputId: 'in-1' })
    await owner.close()
    reset()

    const view = await host.observe(harness, { threadId: THREAD })
    expect(await view.settled({ inputId: 'in-1' })).toMatchObject({
      inputId: 'in-1',
      outcome: 'completed',
    })
    expect(setups.count).toBe(0)
    expect(isOpen()).toBe(false)

    const later = view.settled({ inputId: 'in-2' })
    const again = await host.open(harness, { threadId: THREAD })
    await again.send('Again.', { inputId: 'in-2' })
    expect(await later).toMatchObject({ inputId: 'in-2', outcome: 'completed' })
    await again.close()

    const stop = new AbortController()
    const never = view.settled({ inputId: 'in-3', signal: stop.signal })
    stop.abort(new Error('gave up'))
    await expect(never).rejects.toThrow('gave up')
    await host.close()
  })
})

describe('host.observe snapshot', () => {
  it('matches session.snapshot() of the same thread state', async () => {
    const deploy = toolDefinition({
      name: 'deploy',
      description: 'Deploy',
      inputSchema: z.object({}),
      needsApproval: true,
    }).server(async () => 'deployed')
    const { plugin } = stdioLikePlugin()
    const harness = defineHarness({
      name: 'test/observe-snapshot',
      adapter: mockAdapter([() => toolCall('deploy', {}, 'c1')]).adapter,
      tools: [deploy],
      plugins: () => [plugin],
    })
    const host = createHarnessHost({
      persistence: memoryPersistence(),
      log: { bufferStreamWriteMs: 0 },
      lifecycle: { closeIdleSessionsAfterMs: 0 },
    })
    const session = await host.open(harness, { threadId: THREAD })
    await session.send('Deploy.')
    const live = session.snapshot()
    expect(live.status).toBe('requires_action')
    expect(live.pendingWaits).toHaveLength(1)
    await session.close()
    expect(host.isOpen(harness, { threadId: THREAD })).toBe(false)

    const view = await host.observe(harness, { threadId: THREAD })

    // The close appends to the log, so only the cursor moved on.
    expect(await view.snapshot()).toEqual({
      ...live,
      cursor: expect.any(String),
    })
    await host.close()
  })
})

describe('host.observe snapshot of a running turn', () => {
  /**
   * Two hosts on one log, as behind a load balancer. `owner` runs the
   * turns. `other` only reads the log, with `host.observe`. The `deploy`
   * tool runs until `release()`, after an approval when `needsApproval`.
   * `hold` is a command that runs until `releaseHold()`.
   */
  async function twoHosts({ needsApproval }: { needsApproval: boolean }) {
    let started = () => {}
    const running = new Promise<void>((resolve) => {
      started = resolve
    })
    let release = () => {}
    const released = new Promise<void>((resolve) => {
      release = resolve
    })
    let holdStarted = () => {}
    const holding = new Promise<void>((resolve) => {
      holdStarted = resolve
    })
    let releaseHold = () => {}
    const holdReleased = new Promise<void>((resolve) => {
      releaseHold = resolve
    })
    const deploy = toolDefinition({
      name: 'deploy',
      description: 'Deploy',
      inputSchema: z.object({}),
      needsApproval,
    }).server(async () => {
      started()
      await released
      return 'deployed'
    })
    const hold = definePlugin({
      name: 'test/hold',
      setup: () => ({
        commands: {
          hold: defineCommand({
            description: 'Hold',
            run: async () => {
              holdStarted()
              await holdReleased
              return 'held'
            },
          }),
        },
      }),
    })
    const persistence = memoryPersistence()
    const harness = defineHarness({
      name: 'test/observe-running',
      adapter: mockAdapter([
        () => toolCall('deploy', {}, 'c1'),
        () => text('Deployed.'),
      ]).adapter,
      tools: [deploy],
      plugins: () => [hold],
    })
    const hostOf = (hostId: string) =>
      createHarnessHost({
        persistence,
        log: { bufferStreamWriteMs: 0 },
        ownership: { hostId },
      })
    const owner = hostOf('owner')
    const other = hostOf('other')
    const session = await owner.open(harness, { threadId: THREAD })
    const observed = async () =>
      (await other.observe(harness, { threadId: THREAD })).snapshot()
    const close = async () => {
      release()
      releaseHold()
      await owner.close()
      await other.close()
    }
    const openOnOther = () => other.open(harness, { threadId: THREAD })
    return {
      session,
      observed,
      openOnOther,
      running,
      release,
      holding,
      releaseHold,
      close,
    }
  }

  it('reports running and no answered waits while a resumed turn runs', async () => {
    const { session, observed, running, release, close } = await twoHosts({
      needsApproval: true,
    })
    await session.send('Deploy.')
    const [wait] = session.snapshot().pendingWaits
    expect((await observed()).status).toBe('requires_action')

    const receipt = await session.resolve({
      resume: [
        { interruptId: wait!.waitId, status: 'resolved', payload: true },
      ],
    })
    expect(receipt.status).not.toBe('rejected')
    await running

    const live = session.snapshot()
    expect(live).toMatchObject({ status: 'running', pendingWaits: [] })
    expect(await observed()).toMatchObject({
      status: 'running',
      pendingWaits: [],
    })

    release()
    await waitFor(() => expect(session.snapshot().status).toBe('idle'))
    expect(await observed()).toMatchObject({ status: 'idle', pendingWaits: [] })
    await close()
  })

  it('reports running and no answered waits in a session open on the host that lost the thread', async () => {
    const { session, openOnOther, running, close } = await twoHosts({
      needsApproval: true,
    })
    await session.send('Deploy.')
    const [wait] = session.snapshot().pendingWaits
    // The other host opens the thread, and answers the stopped turn there:
    // it owns the log from now on, and runs the resumed turn.
    const other = await openOnOther()
    await other.resolve({
      resume: [
        { interruptId: wait!.waitId, status: 'resolved', payload: true },
      ],
    })
    await running

    expect(other.snapshot()).toMatchObject({
      status: 'running',
      pendingWaits: [],
    })
    expect(session.snapshot()).toMatchObject({
      status: 'running',
      pendingWaits: [],
    })
    await close()
  })

  it('reports running while a prompt turn runs', async () => {
    const { session, observed, running, release, close } = await twoHosts({
      needsApproval: false,
    })
    const sent = session.send('Deploy.')
    await running

    expect(session.snapshot().status).toBe('running')
    expect((await observed()).status).toBe('running')

    release()
    await sent
    expect((await observed()).status).toBe('idle')
    await close()
  })

  function pausingReply(messageId: string, first: string, rest: string) {
    let firstPartWritten = () => {}
    const paused = new Promise<void>((resolve) => {
      firstPartWritten = resolve
    })
    let finishStream = () => {}
    const resumed = new Promise<void>((resolve) => {
      finishStream = resolve
    })
    const reply = async function* (): AsyncGenerator<StreamChunk> {
      yield {
        type: EventType.RUN_STARTED,
        runId: `r-${messageId}`,
        threadId: THREAD,
        timestamp: 1,
      }
      yield {
        type: EventType.TEXT_MESSAGE_START,
        messageId,
        role: 'assistant' as const,
        timestamp: 2,
      }
      yield {
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId,
        delta: first,
        timestamp: 3,
      }
      firstPartWritten()
      await resumed
      yield {
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId,
        delta: rest,
        timestamp: 4,
      }
      yield {
        type: EventType.TEXT_MESSAGE_END,
        messageId,
        timestamp: 5,
      }
      yield {
        type: EventType.RUN_FINISHED,
        runId: `r-${messageId}`,
        threadId: THREAD,
        finishReason: 'stop',
        timestamp: 6,
      }
    }
    return { reply, paused, finishStream }
  }
  function assistantTextOf(view: ReturnType<typeof createSessionView>) {
    return view.store
      .get()
      .messages.filter((m) => m.role === 'assistant')
      .flatMap((m) => m.parts)
      .filter((p) => p.type === 'text')
      .map((p) => p.text)
      .join('')
  }
  it('replays chunks streamed before a view opened mid-turn on host.observe', async () => {
    const { reply, paused, finishStream } = pausingReply(
      'm1',
      'Hello ',
      'world.',
    )
    const persistence = memoryPersistence()
    const harness = defineHarness({
      name: 'test/mid-turn-observe-view',
      adapter: mockAdapter([reply]).adapter,
    })
    const hostOf = (hostId: string) =>
      createHarnessHost({
        persistence,
        log: { bufferStreamWriteMs: 0 },
        ownership: { hostId },
      })
    const owner = hostOf('owner')
    const other = hostOf('other')
    const ownerSession = await owner.open(harness, { threadId: THREAD })
    const sending = ownerSession.send('Greet me')
    await paused
    await waitFor(async () => {
      const obs = await other.observe(harness, { threadId: THREAD })
      const snap = await obs.snapshot()
      expect(snap.status).toBe('running')
      expect(snap.activeOperations.length).toBeGreaterThan(0)
    })
    const handler = createHarnessHandler({
      host: other,
      harness,
      openAccess: { user: { id: 'u' } },
      media: { secret: 'test-secret-key-at-least-32-bytes' },
    })
    const client = createHarnessClient({
      url: BASE,
      threadId: THREAD,
      fetch: (input, init) => handler(new Request(input, init)),
    })
    const view = createSessionView(client)
    await view.ready
    await waitFor(() => expect(assistantTextOf(view)).toBe('Hello '))
    finishStream()
    await sending
    await waitFor(() => expect(view.store.get().status).toBe('idle'))
    expect(assistantTextOf(view)).toBe('Hello world.')
    view.dispose()
    await owner.close()
    await other.close()
  })
  it('replays chunks streamed before a view opened mid-turn on a host that lost ownership', async () => {
    const { reply, paused, finishStream } = pausingReply(
      'm2',
      'Hello ',
      'world.',
    )
    const deploy = toolDefinition({
      name: 'deploy',
      description: 'Deploy',
      inputSchema: z.object({}),
      needsApproval: true,
    }).server(async () => 'deployed')
    const persistence = memoryPersistence()
    const harness = defineHarness({
      name: 'test/mid-turn-lost-owner-view',
      adapter: mockAdapter([() => toolCall('deploy', {}, 'c1'), reply]).adapter,
      tools: [deploy],
    })
    const hostOf = (hostId: string) =>
      createHarnessHost({
        persistence,
        log: { bufferStreamWriteMs: 0 },
        ownership: { hostId },
      })
    const hostA = hostOf('host-a')
    const hostB = hostOf('host-b')
    const sessionA = await hostA.open(harness, { threadId: THREAD })
    await sessionA.send('Deploy.')
    const [wait] = sessionA.snapshot().pendingWaits
    const sessionB = await hostB.open(harness, { threadId: THREAD })
    const resolving = sessionB.resolve({
      resume: [
        { interruptId: wait!.waitId, status: 'resolved', payload: true },
      ],
    })
    await paused
    await waitFor(() => {
      const snap = sessionA.snapshot()
      expect(snap.status).toBe('running')
      expect(snap.activeOperations.length).toBeGreaterThan(0)
    })
    const view = createSessionView(sessionA)
    await view.ready
    await waitFor(() => expect(assistantTextOf(view)).toBe('Hello '))
    finishStream()
    await resolving
    await waitFor(() => expect(view.store.get().status).toBe('idle'))
    expect(assistantTextOf(view)).toBe('Hello world.')
    view.dispose()
    await hostA.close()
    await hostB.close()
  })

  it('stays idle on another host while a command runs', async () => {
    const { session, observed, holding, releaseHold, close } = await twoHosts({
      needsApproval: false,
    })
    const command = session.runCommand({ name: 'hold' })
    await holding

    expect(session.snapshot().status).toBe('idle')
    expect((await observed()).status).toBe('idle')

    releaseHold()
    await command
    await close()
  })

  it('hides answered waits of a running resolve while a command is applied', async () => {
    const { session, observed, running, release, holding, releaseHold, close } =
      await twoHosts({
        needsApproval: true,
      })
    const command = session.runCommand({ name: 'hold' })
    await holding
    await session.send('Deploy.')
    const [wait] = session.snapshot().pendingWaits
    const receipt = await session.resolve({
      resume: [
        { interruptId: wait!.waitId, status: 'resolved', payload: true },
      ],
    })
    expect(receipt.status).not.toBe('rejected')
    await running

    expect(session.snapshot()).toMatchObject({
      status: 'running',
      pendingWaits: [],
    })
    expect(await observed()).toMatchObject({
      status: 'running',
      pendingWaits: [],
    })

    release()
    releaseHold()
    await command
    await close()
  })
})

describe('host.observe', () => {
  it('streams what open sessions write, shares one fold, and does not hold the session', async () => {
    const { host, harness, persistence, seed, isOpen } = setup()
    const reads = vi.spyOn(persistence.stores.log, 'getSnapshot')
    const first = await host.observe(harness, { threadId: THREAD })
    const second = await host.observe(harness, { threadId: THREAD })
    const reading = new AbortController()
    const replies: Array<string> = []
    const streamed = (async () => {
      const events = first.events({ signal: reading.signal })
      for await (const { event } of events) {
        if (event.type === EventType.TEXT_MESSAGE_CONTENT) {
          replies.push(event.delta)
        }
      }
    })()

    await seed()
    // The stream reads, and the session closed on idle all the same.
    expect(isOpen()).toBe(false)
    expect(hostCountsOf(host).sessions).toBe(0)
    // A new session of the thread writes to the same log.
    await seed()

    await waitFor(() => expect(replies).toEqual(['Hello back.', 'Hello back.']))
    const transcript = await second.transcript()
    expect(transcript.map((message) => message.content)).toEqual([
      'Hello.',
      'Hello back.',
      'Hello.',
      'Hello back.',
    ])
    // Each fold of the log reads its snapshot once: one fold for the two
    // views and the two sessions.
    expect(reads).toHaveBeenCalledTimes(1)
    reading.abort()
    await streamed
    await host.close()
  })

  it('ends the event reads of its views at host.close', async () => {
    const { host, harness, seed } = setup()
    await seed()
    const view = await host.observe(harness, { threadId: THREAD })
    const seen: Array<SessionEvent> = []
    const reading = (async () => {
      for await (const entry of view.events()) seen.push(entry)
    })()
    // The read has the log open, and it waits for new events.
    await waitFor(() => expect(seen.length).toBeGreaterThan(0))

    await host.close()

    await expect(reading).resolves.toBeUndefined()
    await expect(view.transcript()).rejects.toThrow('The host is closed.')
  })
})

describe('host.observe with access', () => {
  const olga = { id: 'olga', tenantId: 'acme' }
  const cid = { id: 'cid', tenantId: 'acme' }

  it('refuses a stranger and a thread with no entry, and checks a child through its root', async () => {
    const { host, harness, persistence, seed } = setup({
      access: { getUser: () => null, rules: membersOnly() },
    })
    await seed(olga)
    await persistence.stores.sessions.upsert({
      tenantId: 'acme',
      threadId: 'subagent:run-1',
      parentThreadId: THREAD,
      harness: harness.name,
      members: [],
      createdAt: 1,
      updatedAt: 1,
    })
    const observe = (threadId: string, user: HarnessUser) =>
      host.observe(harness, { threadId, user })

    await expect(observe(THREAD, cid)).rejects.toBeInstanceOf(AccessDeniedError)
    await expect(observe('subagent:run-1', cid)).rejects.toBeInstanceOf(
      AccessDeniedError,
    )
    // No entry is not found: the same answer as a refusal, and no entry.
    await expect(observe('t-none', olga)).rejects.toBeInstanceOf(
      AccessDeniedError,
    )
    expect(
      await host.sessions.get({ threadId: 't-none', user: olga }),
    ).toBeUndefined()
    const child = await observe('subagent:run-1', olga)
    expect(await child.transcript()).toEqual([])
    await host.close()
  })
})

describe('host.observe of a child thread', () => {
  it('throws when the parent of the child has no index entry', async () => {
    const { host, harness, persistence } = setup()
    await persistence.stores.sessions.upsert({
      threadId: 'subagent:run-1',
      parentThreadId: 't-gone',
      harness: harness.name,
      members: [],
      createdAt: 1,
      updatedAt: 1,
    })

    await expect(
      host.observe(harness, { threadId: 'subagent:run-1' }),
    ).rejects.toThrow(/no entry for thread "t-gone"/)
    await host.close()
  })

  it('throws on a host without stores.sessions', async () => {
    const { log } = memoryPersistence().stores
    const host = createHarnessHost({ persistence: { stores: { log } } })
    const harness = defineHarness({
      name: 'test/observe',
      adapter: mockAdapter([]).adapter,
    })

    await expect(
      host.observe(harness, { threadId: `${THREAD}/agent/run-1` }),
    ).rejects.toThrow(/a child thread needs stores.sessions/)
    await host.close()
  })
})

describe('the read routes', () => {
  it('mount nothing and write nothing for snapshot, transcript, and events', async () => {
    const { host, harness, setups, writes, seed, reset, isOpen } = setup()
    await seed()
    reset()
    const handler = createHarnessHandler({ host, harness, openAccess: true })
    const get = (route: string) =>
      handler(new Request(`${BASE}/${route}?threadId=${THREAD}`))

    const snapshot = await (await get('snapshot')).json()
    const transcript: Array<{ content: string }> = await (
      await get('transcript')
    ).json()
    // The events stream follows the log, so it reads until the answer.
    const events = await readSse<unknown>(await get('events'), (frame) =>
      JSON.stringify(frame).includes('Hello back.'),
    )

    expect(snapshot.status).toBe('idle')
    expect(transcript.map((message) => message.content)).toEqual([
      'Hello.',
      'Hello back.',
    ])
    expect(JSON.stringify(events)).toContain('Hello back.')
    expect(setups.count).toBe(0)
    expect(writes()).toBe(0)
    expect(isOpen()).toBe(false)
    await host.close()
  })

  it('opens the session of a socket at its first input, not at subscribe or snapshot', async () => {
    const { host, harness, setups, seed, reset } = setup()
    await seed()
    reset()
    const { socket, sent, closed, receive } = fakeSocket()
    handleHarnessSocket({
      host,
      harness,
      socket,
      request: new Request(`${BASE}/socket`),
      openAccess: true,
    })

    /** The answer deltas that the socket sent. */
    const answers = () =>
      sent.filter(
        (frame) =>
          frame.type === 'harness.event' &&
          frame.event.type === EventType.TEXT_MESSAGE_CONTENT,
      ).length
    receive({ type: 'harness.subscribe', threadId: THREAD })
    receive({ type: 'harness.snapshot' })
    // The subscribe streams the log: the answer of the seed turn.
    await waitFor(() => {
      expect(
        sent
          .filter((frame) => frame.type !== 'harness.event')
          .map((frame) => frame.type),
      ).toEqual(['harness.hello', 'harness.snapshot'])
      expect(answers()).toBe(1)
    })
    expect(setups.count).toBe(0)

    receive({
      type: 'harness.input',
      requestId: 'r-1',
      input: { op: 'prompt', message: 'Again.' },
    })

    // The stream goes on with the turn of the session that the input opened.
    await waitFor(() => expect(answers()).toBe(2))
    expect(setups.count).toBe(1)
    expect(closed).toEqual([])
    socket.close()
    await host.close()
  })
})
