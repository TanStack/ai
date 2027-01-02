import { expect, it, vi } from 'vitest'
import { z } from 'zod'
import { EventType, toolDefinition } from '@tanstack/ai'
import { fakeText } from '@tanstack/ai/testing'
import { memoryPersistence } from '@tanstack/ai-persistence'
import {
  createHarnessHost,
  HARNESS_EVENTS,
  defineHarness,
  definePlugin,
  membersOnly,
  logIdOf,
} from '../src'
import { createSessionView } from '../src/view'
import {
  CRASHING_OWNERSHIP,
  gate,
  mockAdapter,
  messageTexts,
  toolCall,
  ownershipExpired,
  storedThreadState,
} from './helpers'

const threadId = 'stop'
const batch = (...names: Array<string>) => ({
  text: 'Checking.',
  toolCalls: names.map((name) => ({ name, id: name, input: {} })),
})

function setup(
  names: Array<string>,
  sequential = false,
  onServer?: () => Promise<void>,
  onValidate?: () => Promise<void>,
) {
  const effects: Array<string> = []
  const adapter = fakeText()
  adapter.setResponses([batch(...names), { text: 'Fresh' }])
  const harness = defineHarness({
    name: 'test/cancel-waiting',
    adapter,
    toolExecution: sequential ? 'sequential' : 'parallel',
    tools: names.map((name) => {
      if (name === 'typed' || name === 'optional')
        return toolDefinition({
          name,
          description: name,
          outputSchema:
            name === 'optional'
              ? z.string().optional()
              : z.string().refine(async (value) => {
                  await onValidate?.()
                  return value === 'ok'
                }),
        }).client()
      const tool = toolDefinition({
        name,
        description: name,
        needsApproval: name === 'publish' || name === 'gated',
      })
      return name === 'publish' || name === 'lookup'
        ? tool.server(async () => {
            await onServer?.()
            return effects.push(name)
          })
        : tool.client()
    }),
  })
  const persistence = memoryPersistence()
  const open = async () => {
    const host = createHarnessHost({ persistence })
    const session = await host.open(harness, { threadId })
    return { host, session }
  }
  return { adapter, harness, persistence, open, effects }
}

it('keeps finished browser results and closes the whole batch in one write', async () => {
  const names = ['done', 'pending', 'publish', 'lookup']
  const { open, persistence, adapter, effects } = setup(names)
  const { host, session } = await open()
  const turn = session.send('Check', { inputId: 'go' })
  await turn
  const view = createSessionView(session)
  await view.ready
  const ended = vi.fn()
  view.on('turnEnd', ended)
  const { approvals, clientTools } = view.store.get()
  clientTools.find((tool) => tool.tool === 'done')!.resolve('42')
  approvals[0]!.approve()
  // The pending browser call still holds both the approval and the result.
  const append = vi.spyOn(persistence.stores.log, 'append')
  await view.cancel({ inputId: 'stop' })
  const writes = append.mock.calls.map(([write]) => write.records)
  const stop = writes.find((records) =>
    records.some((r) => r.type === 'harness.input' && r.inputId === 'stop'),
  )
  expect(stop?.map((r) => r.type)).toEqual(
    expect.arrayContaining([
      'harness.transcript',
      'harness.interrupt.end',
      'harness.interrupted',
      'harness.run.update',
      'harness.input.applied',
    ]),
  )
  expect(
    stop?.filter((r) => r.type === 'harness.event').map((r) => r.event),
  ).toMatchObject([
    ...names.map((toolCallId) => ({
      type: EventType.TOOL_CALL_RESULT,
      toolCallId,
    })),
    { name: HARNESS_EVENTS.inputApplied, value: { endedTurn: true } },
  ])
  await vi.waitFor(() => expect(view.store.get().status).toBe('idle'))
  await vi.waitFor(() =>
    expect(ended).toHaveBeenCalledWith({ operationId: turn.id }),
  )
  expect(ended).toHaveBeenCalledOnce()
  for (const message of view.store.get().messages) {
    if (message.role === 'assistant')
      expect(message.parts).not.toContainEqual(
        expect.objectContaining({ type: 'tool-call', status: 'running' }),
      )
  }
  view.dispose()
  await host.close()

  const next = await open()
  expect(next.session.snapshot().pendingWaits).toEqual([])
  const state = await storedThreadState(persistence.stores.log, { threadId })
  expect(state.tree.get(turn.id)?.status).toBe('cancelled')
  expect(await next.session.settled({ inputId: 'go' })).toMatchObject({
    outcome: 'interrupted',
  })
  const messages = await next.session.transcript()
  expect(
    messages.filter((m) => m.role === 'assistant').map((m) => m.content),
  ).toEqual(['Checking.'])
  const results = messages.filter((m) => m.role === 'tool')
  expect(results.map((m) => m.toolCallId).sort()).toEqual([...names].sort())
  expect(results.find((m) => m.toolCallId === 'done')).toMatchObject({
    content: '42',
    metadata: { tanstack: { toolResultKind: 'text' } },
  })
  expect(
    results.filter(
      (m) => m.metadata?.tanstack?.toolResultOutcome === 'cancelled',
    ),
  ).toHaveLength(3)
  expect(adapter.state.callCount).toBe(1)
  expect((await next.session.send('Next')).text).toBe('Fresh')
  expect(effects).toEqual([])
  await next.host.close()
})

it('sends staged results while a turn with visible waits still reports running', async () => {
  const { harness, persistence } = setup(['one', 'two'])
  const disposing = gate()
  const finish = gate()
  const plugin = definePlugin({
    name: 'pause',
    lifetime: 'turn',
    setup: async (ctx) => {
      await ctx.resources.acquire(
        () => true,
        async () => {
          disposing.open()
          await finish.opened
        },
      )
    },
  })
  const host = createHarnessHost({ persistence })
  const session = await host.open(
    defineHarness({ ...harness, plugins: () => [plugin] }),
    { threadId },
  )
  const turn = session.send('Go')
  await disposing.opened
  const view = createSessionView(session)
  await view.ready
  expect(view.store.get().status).toBe('running')
  const ended = vi.fn()
  view.on('turnEnd', ended)
  view.store.get().clientTools[0]!.resolve('done')
  await view.cancel()
  finish.open()
  await Promise.allSettled([turn])
  await vi.waitFor(() => expect(ended).toHaveBeenCalledOnce())
  const messages = await session.transcript()
  expect(
    messages.filter((m) => m.role === 'assistant').map((m) => m.content),
  ).toEqual(['Checking.'])
  expect(messages).toContainEqual(
    expect.objectContaining({ role: 'tool', content: 'done' }),
  )
  view.dispose()
  await host.close()
})

it.each(['harness.interrupt', 'harness.interrupted'])(
  'ends the turn once when Stop arrives during %s',
  async (point) => {
    const { open, persistence } = setup(['publish'])
    const { host, session } = await open()
    const log = persistence.stores.log
    const append = log.append.bind(log)
    const view = createSessionView(session)
    await view.ready
    const ended = vi.fn()
    view.on('turnEnd', ended)
    const turn = session.send('Go')
    let stop: ReturnType<typeof session.cancel> | undefined
    vi.spyOn(log, 'append').mockImplementation(async (write) => {
      if (write.records.some((record) => record.type === point)) {
        stop ??= session.cancel({ operationId: turn.id })
      }
      await new Promise<void>((resolve) => setImmediate(resolve))
      return append(write)
    })
    await Promise.allSettled([turn])
    expect(await stop).toMatchObject({ status: 'accepted' })
    await session.whenIdle()
    expect(session.snapshot().pendingWaits).toEqual([])
    await vi.waitFor(() => expect(ended).toHaveBeenCalledOnce())
    view.dispose()
    await host.close()
  },
)

it('releases the next prompt in the queue without resuming the stopped turn', async () => {
  const { open, effects } = setup(['publish'])
  const { host, session } = await open()
  const turn = session.send('Go')
  const later = session.send('Next')
  await later.receipt
  await turn
  await session.cancel({ operationId: turn.id })
  expect((await later).text).toBe('Fresh')
  expect(effects).toEqual([])
  await host.close()
})

it('opens no second sequential wait and ignores a retry during a later turn', async () => {
  const { open, adapter, persistence, harness } = setup(['one', 'two'], true)
  adapter.setResponses([
    batch('one', 'two'),
    { toolCalls: [{ name: 'two', id: 'later', input: {} }] },
  ])
  let checks = 0
  const owner = createHarnessHost({
    persistence,
    acceptInput: async (input) => {
      // Let the retry finish its access check first.
      if (input.op === 'cancel' && ++checks === 1)
        await new Promise<void>((resolve) => setImmediate(resolve))
      return input
    },
  })
  const first = await owner.open(harness, { threadId })
  const turn = first.send('Go')
  await turn
  expect(first.snapshot().pendingWaits).toHaveLength(1)
  const options = { operationId: turn.id, inputId: 'stop' }
  const stale = {
    ...options,
    inputId: 'stale',
    results: [{ interruptId: 'old', output: 1 }],
  }
  const [rejected, retry] = await Promise.all([
    first.cancel(stale),
    first.cancel(stale),
  ])
  expect(retry).toEqual(rejected)
  expect(rejected).toMatchObject({
    status: 'rejected',
    reason: 'unknown_question',
  })
  const receipt = await first.cancel(options)
  expect(receipt.status).toBe('accepted')
  expect(first.snapshot().pendingWaits).toEqual([])
  expect(
    (await first.transcript()).filter((m) => m.role === 'tool'),
  ).toHaveLength(2)
  await owner.close()

  const { host, session } = await open()
  await session.send('Again')
  const later = session.snapshot().pendingWaits
  expect(later).toHaveLength(1)
  expect(await session.cancel(stale)).toEqual(rejected)
  expect(await session.cancel(options)).toEqual(receipt)
  expect(await session.cancel({ operationId: turn.id })).toMatchObject({
    status: 'rejected',
    reason: 'not_running',
  })
  expect(session.snapshot().pendingWaits).toEqual(later)
  await host.close()
})

it.each(['stop', 'approve', 'decline'])(
  'honours the first decision on an approval (%s)',
  async (first) => {
    const { open, adapter, effects } = setup(['publish'])
    const { host, session } = await open()
    const turn = session.send('Publish')
    await turn
    const interruptId = session.snapshot().pendingWaits[0]!.waitId
    const stop = () => session.cancel({ operationId: turn.id })
    const resolve = () =>
      session.resolve({
        resume: [
          { interruptId, status: 'resolved', payload: first !== 'decline' },
        ],
      })
    const [won, lost] = await Promise.all(
      first === 'stop' ? [stop(), resolve()] : [resolve(), stop()],
    )
    expect(won.status).toBe('accepted')
    expect(lost.status).toBe('rejected')
    await session.whenIdle()
    expect(session.snapshot().pendingWaits).toEqual([])
    expect(effects).toEqual(first === 'approve' ? ['publish'] : [])
    expect(adapter.state.callCount).toBe(first === 'stop' ? 1 : 2)
    await host.close()
  },
)

it('requires answer access to supply results and rejects a result for an approval', async () => {
  const { harness, persistence } = setup(['publish', 'page'])
  let canAnswer = false
  const user = { id: 'sender' }
  const host = createHarnessHost({
    persistence,
    access: {
      getUser: () => user,
      rules: { isAllowed: ({ action }) => action !== 'answer' || canAnswer },
    },
  })
  const session = await host.open(harness, { threadId, user })
  const turn = session.send('Go')
  await turn
  const waits = session.snapshot().pendingWaits
  const options = (kind: string) => ({
    operationId: turn.id,
    results: [
      {
        interruptId: waits.find((w) => w.kind === kind)!.waitId,
        output: true,
      },
    ],
  })
  await expect(session.cancel(options('client-tool'))).rejects.toThrow()
  await expect(
    session.schedule({
      at: Date.now() + 60_000,
      input: { op: 'cancel', ...options('client-tool') },
    }),
  ).rejects.toMatchObject({ action: 'answer' })
  canAnswer = true
  expect(await session.cancel(options('approval'))).toMatchObject({
    status: 'rejected',
    reason: 'invalid_answer',
  })
  expect(session.snapshot().pendingWaits).toEqual(waits)
  canAnswer = false
  const view = createSessionView(session)
  await view.ready
  view.store.get().clientTools[0]!.resolve('done')
  await view.cancel({ results: [] })
  expect(session.snapshot().pendingWaits).toEqual([])
  view.dispose()
  await host.close()
})

it.each([
  { names: ['one', 'two'], failed: false },
  { names: ['gated', 'one', 'lookup'], failed: false },
  { names: ['gated', 'one', 'lookup'], failed: true },
])(
  'keeps a previous answer once when stopping the next wait ($names, failed=$failed)',
  async ({ names, failed }) => {
    const { open, effects, adapter } = setup(names, true)
    const { session, host } = await open()
    await session.send('Go')
    const clientAnswer = failed
      ? {
          payload: { error: 'offline' },
          metadata: { tanstack: { state: 'output-error' } },
        }
      : { payload: 'first ok' }
    await session.resolve({
      resume: session.snapshot().pendingWaits.map(({ waitId, kind }) => ({
        interruptId: waitId,
        status: 'resolved',
        ...(kind === 'approval' ? { payload: true } : clientAnswer),
      })),
    })
    await session.whenIdle()
    const [next] = session.snapshot().pendingWaits
    const receipt = await session.cancel({
      operationId: next!.runId,
      results: failed ? [] : [{ interruptId: next!.waitId, output: 'last ok' }],
    })
    expect(receipt.status).toBe('accepted')
    await host.close()

    const reopened = await open()
    const tools = (await reopened.session.transcript()).filter(
      (m) => m.role === 'tool',
    )
    expect(tools.map((m) => m.toolCallId).sort()).toEqual([...names].sort())
    expect(tools.find((m) => m.toolCallId === 'one')).toMatchObject(
      failed ? { error: 'offline' } : { content: 'first ok' },
    )
    const last = names.includes('gated') ? 'gated' : 'two'
    expect(tools.find((m) => m.toolCallId === last)).toMatchObject(
      failed ? { error: 'Tool execution cancelled' } : { content: 'last ok' },
    )
    expect(effects).toEqual([])
    expect(adapter.state.callCount).toBe(1)
    await reopened.host.close()
  },
)

it.each(['harness.input.applied', 'server', 'harness.interrupted'] as const)(
  'stops a resume during takeover at %s',
  async (point) => {
    const recovering = gate()
    const resume = gate()
    const started = gate()
    const finish = gate()
    const validating = gate()
    const checked = gate()
    const names = [point === 'server' ? 'publish' : 'gated', 'tab']
    if (point === 'harness.input.applied') names.push('typed')
    const { open, persistence, adapter, harness } = setup(
      names,
      false,
      async () => {
        started.open()
        await finish.opened
      },
      async () => {
        validating.open()
        await checked.opened
      },
    )
    const owner = createHarnessHost({
      persistence,
      ownership: CRASHING_OWNERSHIP,
    })
    const other = createHarnessHost({ persistence })
    const next = await other.open(
      defineHarness({
        ...harness,
        durability: {
          recover: async ({ decision }) => {
            recovering.open()
            await resume.opened
            return decision
          },
        },
      }),
      { threadId },
    )
    const session = await owner.open(harness, { threadId })
    try {
      await session.send('Go')
      const waits = session.snapshot().pendingWaits
      const log = persistence.stores.log
      const append = log.append.bind(log)
      const write = vi
        .spyOn(log, 'append')
        .mockImplementation(async (batch) => {
          if (batch.records.some((r) => r.type === point)) {
            write.mockRestore()
            started.open()
            await finish.opened
          }
          return append(batch)
        })
      await session.resolve({
        inputId: 'answer',
        resume: waits.map(({ waitId, kind }) => ({
          interruptId: waitId,
          status: 'resolved',
          payload: kind === 'approval' ? true : 'saved',
        })),
      })
      await started.opened
      await ownershipExpired()
      const recovery = next.recoverPendingWork()
      await recovering.opened
      const tab = waits.find(
        (wait) => wait.interrupt?.metadata?.toolName === 'tab',
      )!
      const stopping = next.cancel({
        operationId: waits[0]!.runId,
        results:
          point === 'harness.input.applied'
            ? [{ interruptId: tab.waitId, output: 'new' }]
            : [],
      })
      if (point === 'harness.input.applied') {
        await validating.opened
        resume.open()
        await vi.waitFor(() => expect(next.snapshot().queuedTurns).toBe(1))
        checked.open()
      }
      expect((await stopping).status).toBe('accepted')
      resume.open()
      await recovery
      await next.whenIdle()
      expect(await next.settled({ inputId: 'answer' })).toMatchObject({
        outcome: 'aborted',
      })
      expect(next.snapshot().pendingWaits).toEqual([])
      // Only the server action started on the old host has an unknown outcome.
      const transcript = await next.transcript()
      expect(transcript.find((m) => m.toolCallId === 'tab')).toMatchObject({
        content: point === 'harness.input.applied' ? 'new' : 'saved',
      })
      expect(transcript.filter((m) => m.role === 'tool')).toHaveLength(
        names.length,
      )
      if (names.includes('typed'))
        expect(transcript.find((m) => m.toolCallId === 'typed')?.error).toBe(
          'Invalid client tool output',
        )
      expect(
        transcript.find(
          (m) => m.toolCallId === (point === 'server' ? 'publish' : 'gated'),
        )?.error,
      ).toContain(point === 'server' ? 'may or may not have run' : 'cancelled')
      expect(adapter.state.callCount).toBe(1)
    } finally {
      finish.open()
      resume.open()
      checked.open()
      await owner.close()
      await other.close()
    }
    const fresh = await open()
    await fresh.session.recoverPendingWork()
    expect(fresh.session.snapshot().pendingWaits).toEqual([])
    expect((await fresh.session.send('Next')).text).toBe('Fresh')
    await fresh.host.close()
  },
)

it('stops a recovered prompt whose wait was saved before it settled', async () => {
  const started = gate()
  const finish = gate()
  const { open, persistence, adapter } = setup(
    ['lookup', 'publish'],
    false,
    async () => {
      started.open()
      await finish.opened
    },
  )
  adapter.setResponses([batch('lookup'), batch('publish'), { text: 'Fresh' }])
  const first = await open()
  const log = persistence.stores.log
  const append = log.append.bind(log)
  const write = vi.spyOn(log, 'append').mockImplementation(async (batch) => {
    if (
      batch.records.some(
        (r) =>
          r.type === 'harness.input.settled' && r.outcome === 'interrupted',
      )
    )
      throw new Error('Failed to settle')
    return append(batch)
  })
  const turn = first.session.send('Go', { inputId: 'original' })
  await started.opened
  const steer = first.session.send('Also', { mode: 'steer', inputId: 'joined' })
  await steer.receipt
  finish.open()
  await Promise.allSettled([turn, steer])
  write.mockRestore()
  await first.host.close()

  const { host, session } = await open()
  await session.recoverPendingWork()
  const [wait] = session.snapshot().pendingWaits
  expect(await session.cancel({ operationId: wait!.runId })).toMatchObject({
    status: 'accepted',
  })
  expect((await session.send('Next')).text).toBe('Fresh')
  expect(await session.settled({ inputId: 'original' })).toMatchObject({
    outcome: 'aborted',
  })
  expect(await session.settled({ inputId: 'joined' })).toMatchObject({
    outcome: 'aborted',
  })
  expect(adapter.state.callCount).toBe(3)
  await host.close()
})

it('closes calls across assistant segments without replacing provider results', async () => {
  const { harness, persistence } = setup(['tab', 'publish'])
  const read = toolCall('tab', {}, 'tab')
  const { adapter } = mockAdapter([
    () => [
      ...read.slice(0, -1),
      ...toolCall('search', {}, 'web')
        .slice(1, -1)
        .map((chunk) => ({ ...chunk, metadata: { providerExecuted: true } })),
      {
        type: EventType.TOOL_CALL_RESULT,
        toolCallId: 'web',
        content: 'found',
        messageId: 'p',
        role: 'tool',
        metadata: { providerExecuted: true },
        timestamp: 1,
      },
      {
        type: EventType.REASONING_MESSAGE_CONTENT,
        messageId: 'r',
        delta: 'check',
        timestamp: 1,
      },
      ...toolCall('publish', {}, 'publish').slice(1),
    ],
  ])
  const host = createHarnessHost({ persistence })
  const session = await host.open(defineHarness({ ...harness, adapter }), {
    threadId,
  })
  const turn = session.send('Go')
  await turn
  await session.cancel({ operationId: turn.id })
  const results = (await session.transcript()).filter((m) => m.role === 'tool')
  expect(results.map((m) => m.toolCallId).sort()).toEqual(['publish', 'tab'])
  await host.close()
})

it.each([
  'queued',
  'stale result',
  'validating',
  'behind a write',
  'keep access',
  'failed read',
  'failed write',
  'retry',
])('checks access for a queued Stop (%s)', async (point) => {
  const validating = gate()
  const finish = gate()
  const {
    harness: base,
    adapter,
    persistence,
  } = setup(['typed', 'publish'], false, undefined, async () => {
    validating.open()
    await finish.opened
  })
  const harness = defineHarness({
    ...base,
    durability: {
      addRecordsToModelContext: {
        record: ({ messages, record }) =>
          record.type === 'app.signal' && typeof record.text === 'string'
            ? [...messages, { role: 'user', content: record.text }]
            : undefined,
      },
    },
  })
  const owner = { id: 'owner' }
  const user = { id: 'member' }
  const access = { getUser: () => owner, rules: membersOnly() }
  const host = () => createHarnessHost({ persistence, access })
  const first = host()
  const admin = host()
  const worker = host()
  const share = { threadId, userId: user.id, user: owner }
  const log = persistence.stores.log
  const logId = logIdOf({ logId: threadId })
  const release = gate()
  try {
    await first.open(harness, { threadId, user: owner })
    await first.sessions.share({ ...share, role: 'member' })
    const session = await first.open(harness, { threadId, user })
    const turn = session.send('Check')
    await turn
    const waits = session.snapshot().pendingWaits
    const tab = waits.find((w) => w.kind === 'client-tool')!
    const stop = {
      operationId: turn.id,
      results: [{ interruptId: tab.waitId, output: 'ok' }],
    }
    const inputId = 'stop'
    const behindWrite = point === 'behind a write' || point === 'keep access'
    const paused =
      point === 'validating' || point === 'failed read' || behindWrite
    if (!paused) finish.open()
    if (point === 'retry') await session.cancel({ ...stop, inputId })
    await first.close()
    const submit = (id: string, results = stop.results) =>
      admin.submit({
        harness,
        threadId,
        user,
        inputId: id,
        input: { op: 'cancel', ...stop, results },
      })
    const results = [...stop.results]
    if (point === 'stale result')
      results.push({ interruptId: 'stale', output: 'ignored' })
    expect((await submit(inputId, results)).status).toBe('queued')
    const open = () => worker.open(harness, { threadId, user: owner })
    const live = paused ? await open() : undefined
    if (live) await validating.opened
    if (live && behindWrite) {
      // Hold the log while validation finishes and Stop joins the write queue.
      const writing = gate()
      const append = log.append.bind(log)
      vi.spyOn(log, 'append').mockImplementation(async (write) => {
        if (!write.records.some((r) => r.type === 'app.signal'))
          return append(write)
        writing.open()
        await release.opened
        return append(write)
      })
      const signal = (text: string) =>
        live.appendRecords({ records: [{ type: 'app.signal', text }] })
      const firstSignal = signal('A')
      await writing.opened
      const secondSignal = signal('B')
      finish.open()
      await new Promise<void>((resolve) => setImmediate(resolve))
      if (point !== 'keep access') await admin.revoke({ threadId, user })
      release.open()
      await Promise.all([firstSignal, secondSignal])
    } else if (live && point === 'failed read') {
      vi.spyOn(log, 'listOfferedInputs').mockRejectedValueOnce(
        new Error('Temporary read failure'),
      )
      finish.open()
      await live.whenIdle()
    } else if (point === 'failed write') {
      const append = log.append.bind(log)
      const spy = vi.spyOn(log, 'append').mockImplementation(async (write) => {
        if (!write.consumes?.includes(inputId)) return append(write)
        spy.mockRestore()
        await admin.revoke({ threadId, user })
        throw new Error('Write failed before storage')
      })
    } else {
      await admin.sessions.unshare(share)
      await admin.sessions.share({ ...share, role: 'member' })
      finish.open()
    }
    const reopened = live ?? (await open())
    await vi.waitFor(async () =>
      expect(await log.listOfferedInputs({ logId })).toEqual([]),
    )
    const records = (await log.read({ logId })).map((e) => e.record)
    if (behindWrite)
      expect(records.some((r) => r.type === 'app.signal')).toBe(true)
    const rejected = records.filter((r) => r.type === 'harness.offer.rejected')
    if (
      point === 'retry' ||
      point === 'keep access' ||
      point === 'failed read'
    ) {
      expect(rejected).toEqual([])
    } else {
      expect(records).not.toContainEqual(
        expect.objectContaining({ type: 'harness.input', inputId }),
      )
      expect(rejected).toEqual([
        { type: 'harness.offer.rejected', inputId, reason: 'revoked' },
      ])
      expect(reopened.snapshot().pendingWaits).toEqual(waits)
      expect((await reopened.transcript()).some((m) => m.role === 'tool')).toBe(
        false,
      )
      expect((await submit('fresh')).status).toBe('queued')
      await worker.resumePending({ harnesses: [harness] })
      await vi.waitFor(() =>
        expect(reopened.snapshot().pendingWaits).toEqual([]),
      )
    }
    const history = await reopened.transcript()
    expect(history.filter((m) => m.content === 'ok')).toHaveLength(1)
    const chat = vi.spyOn(adapter, 'chatStream')
    expect((await reopened.send('Next')).text).toBe('Fresh')
    if (behindWrite) {
      expect(history.slice(-2).map((m) => m.content)).toEqual(['A', 'B'])
      expect(messageTexts(chat.mock.calls[0]![0]).slice(-3)).toEqual([
        'A',
        'B',
        'Next',
      ])
    }
  } finally {
    finish.open()
    release.open()
    await Promise.all([first.close(), worker.close(), admin.close()])
  }
})

it('authorizes a Stop retry as the sender even after someone else approved', async () => {
  const { persistence, harness } = setup(['gated'], true)
  const owner = { id: 'owner' },
    member = { id: 'member' }
  const access = { getUser: () => owner, rules: membersOnly() }
  const host = createHarnessHost({ persistence, access })
  const admin = await host.open(harness, { threadId, user: owner })
  await host.sessions.share({
    threadId,
    userId: member.id,
    role: 'member',
    user: owner,
  })
  const session = await host.open(harness, { threadId, user: member })
  await session.send('Go')
  await admin.resolve({
    resume: [
      {
        interruptId: admin.snapshot().pendingWaits[0]!.waitId,
        status: 'resolved',
        payload: true,
      },
    ],
  })
  await session.whenIdle()
  const operationId = session.snapshot().pendingWaits[0]!.runId
  const stop = { operationId, inputId: 'stop' }
  const receipt = await session.cancel(stop)
  expect(receipt.status).toBe('accepted')
  expect(await session.cancel(stop)).toEqual(receipt)
  await host.close()
  const fresh = createHarnessHost({ persistence, access })
  expect(
    await fresh.submit({
      harness,
      threadId,
      user: member,
      input: { op: 'cancel', operationId },
      inputId: stop.inputId,
    }),
  ).toEqual({ inputId: stop.inputId, status: 'queued' })
  const reopened = await fresh.open(harness, { threadId, user: member })
  expect(await reopened.cancel(stop)).toEqual(receipt)
  await fresh.close()
})

it('does not delay a running Stop behind a later prompt check', async () => {
  const started = gate(),
    finish = gate(),
    checking = gate(),
    release = gate()
  const { persistence, harness } = setup(['lookup'], false, async () => {
    started.open()
    await finish.opened
  })
  const host = createHarnessHost({
    persistence,
    acceptInput: async (input) => {
      if (input.op === 'prompt' && input.message === 'Next') {
        checking.open()
        await release.opened
      }
      return input
    },
  })
  const session = await host.open(harness, { threadId })
  const turn = session.send('Go')
  await started.opened
  const later = session.send('Next')
  await checking.opened
  try {
    const stopped = vi.fn()
    void session.cancel({ operationId: turn.id }).then(stopped)
    await vi.waitFor(() =>
      expect(stopped).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'accepted' }),
      ),
    )
  } finally {
    release.open()
    finish.open()
    await Promise.allSettled([turn, later])
    await host.close()
  }
})

it('queues a plugin note behind a waiting turn so it cannot overwrite Stop', async () => {
  let note!: (text: string) => Promise<void>
  const plugin = definePlugin({
    name: 'notes',
    setup(ctx) {
      note = ctx.session.note
    },
  })
  const { persistence, harness } = setup(['tab', 'gated'])
  const host = createHarnessHost({ persistence })
  const session = await host.open(
    defineHarness({ ...harness, plugins: () => [plugin] }),
    { threadId },
  )
  await session.send('Go')
  await note('Job done')
  expect(await session.transcript()).not.toContainEqual(
    expect.objectContaining({ content: 'Job done' }),
  )
  await session.resolve({
    resume: session.snapshot().pendingWaits.map(({ kind, waitId }) => ({
      interruptId: waitId,
      status: 'resolved',
      payload: kind === 'approval' ? true : 'saved',
    })),
  })
  await session.whenIdle()
  await session.cancel({
    operationId: session.snapshot().pendingWaits[0]!.runId,
  })
  await session.send('Next')
  const transcript = await session.transcript()
  expect(transcript.filter((m) => m.role === 'tool')).toHaveLength(2)
  expect(transcript).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        toolCallId: 'gated',
        error: 'Tool execution cancelled',
      }),
      expect.objectContaining({ toolCallId: 'tab', content: 'saved' }),
      expect.objectContaining({ content: 'Job done' }),
    ]),
  )
  await host.close()
})

it('keeps the browser result when cancelling an approval reopens the wait', async () => {
  const { open, effects, adapter } = setup(['tab', 'publish'])
  const { host, session } = await open()
  await session.send('Go')
  const view = createSessionView(session)
  await view.ready
  const { clientTools, approvals } = view.store.get()
  clientTools[0]!.resolve('Title')
  approvals[0]!.approve()
  await view.cancel()
  await session.whenIdle()
  if (session.snapshot().pendingWaits.length) {
    await vi.waitFor(() => expect(view.store.get().clientTools).toHaveLength(1))
    await view.cancel()
  }
  expect(session.snapshot().pendingWaits).toEqual([])
  expect(await session.transcript()).toContainEqual(
    expect.objectContaining({ toolCallId: 'tab', content: 'Title' }),
  )
  expect(effects).toEqual([])
  expect(adapter.state.callCount).toBe(1)
  view.dispose()
  await host.close()
})

it('uses the latest browser answer when two cancelled resumes reopen a wait', async () => {
  const { open } = setup(['tab', 'publish'])
  const { host, session } = await open()
  const turn = session.send('Go')
  await turn
  for (const title of ['old', 'new']) {
    const { operationId } = await session.resolve({
      resume: session.snapshot().pendingWaits.map(({ waitId, kind }) => ({
        interruptId: waitId,
        status: 'resolved',
        payload: kind === 'approval' ? true : title,
      })),
    })
    await session.cancel({ operationId })
    await session.whenIdle()
  }
  await session.cancel({ operationId: turn.id })
  expect(await session.transcript()).toContainEqual(
    expect.objectContaining({ toolCallId: 'tab', content: 'new' }),
  )
  await host.close()
})

it.each([false, true])(
  'keeps valid browser results on Stop (after failed resume: %s)',
  async (resume) => {
    const { open } = setup(['typed', 'tab', 'publish'])
    const { host, session } = await open()
    await session.send('Go')
    const view = createSessionView(session)
    await view.ready
    const { clientTools, approvals } = view.store.get()
    for (const tool of clientTools)
      tool.resolve(tool.tool === 'typed' ? 'wrong' : 'valid')
    if (resume) {
      let running = false
      const off = view.store.subscribe(() => {
        if (view.store.get().status === 'running') running = true
      })
      approvals[0]!.approve()
      await vi.waitFor(() => {
        expect(running).toBe(true)
        expect(view.store.get().clientTools).toHaveLength(2)
      })
      off.unsubscribe()
    }
    await view.cancel()
    expect(session.snapshot().pendingWaits).toEqual([])
    const messages = await session.transcript()
    expect(messages).toContainEqual(
      expect.objectContaining({ toolCallId: 'tab', content: 'valid' }),
    )
    expect(messages).toContainEqual(
      expect.objectContaining({
        toolCallId: 'typed',
        error: 'Invalid client tool output',
      }),
    )
    view.dispose()
    await host.close()
  },
)

it('checks omitted outputs against the original tool schemas on Stop', async () => {
  const { open } = setup(['optional', 'typed'])
  const { host, session } = await open()
  const turn = session.send('Go')
  await turn
  await session.cancel({
    operationId: turn.id,
    results: session
      .snapshot()
      .pendingWaits.map((wait) => ({ interruptId: wait.waitId })),
  })
  const results = (await session.transcript()).filter((m) => m.role === 'tool')
  expect(results.map((m) => [m.toolCallId, m.content, m.error])).toEqual([
    ['optional', 'null', undefined],
    ['typed', expect.any(String), 'Invalid client tool output'],
  ])
  await host.close()
})
