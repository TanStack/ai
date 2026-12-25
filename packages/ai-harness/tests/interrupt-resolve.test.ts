import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { EventType, defineInterrupt, toolDefinition } from '@tanstack/ai'
import { memoryLogStore, memoryPersistence } from '@tanstack/ai-persistence'
import { createHarnessHost, defineHarness, definePlugin } from '../src'
import {
  after,
  gate,
  messageTexts,
  mockAdapter,
  text,
  toolCall,
  turnInterrupts,
} from './helpers'
import type { AnyChatMiddleware, StreamChunk } from '@tanstack/ai'
import type { Reply } from './helpers'

// Coverage runs in CI are slow, so polled checks wait up to 5 s.
const waitFor = <T>(
  check: () => T | Promise<T>,
  options?: { timeout?: number; interval?: number },
) => vi.waitFor(check, { timeout: 5_000, ...options })

/** An app interrupt that asks a person to review. */
const review = defineInterrupt({
  id: 'test/review',
  responseSchema: z.object({ ok: z.boolean() }),
})

/** A client tool: the harness has no implementation, the client sends the result. */
const openScreen = toolDefinition({
  name: 'openScreen',
  description: 'Open a screen in the browser. Runs on the client.',
  inputSchema: z.object({ route: z.string() }),
  outputSchema: z.object({ opened: z.boolean() }),
})

/** A model call that fails after it started. */
const fails: Reply = () =>
  (async function* (): AsyncGenerator<StreamChunk> {
    yield {
      type: EventType.RUN_STARTED,
      runId: 'r',
      threadId: 't',
      timestamp: Date.now(),
    }
    throw new Error('model down')
  })()

/**
 * A log and metadata: a host that opens the thread after another one
 * closed takes it at once, as after a restart.
 */
function persistenceFor() {
  const { metadata } = memoryPersistence().stores
  return { stores: { log: memoryLogStore(), metadata } }
}

describe('resolve', () => {
  it('resolves the approval of a tool that harness middleware adds in onConfig', async () => {
    const deploy = toolDefinition({
      name: 'deploy',
      description: 'Deploy. Needs approval.',
      needsApproval: true,
      inputSchema: z.object({ env: z.string() }),
    })
    const { adapter, calls } = mockAdapter([
      () => toolCall('deploy', { env: 'prod' }),
      () => text('Deployed.'),
    ])
    const host = createHarnessHost({
      persistence: { stores: memoryPersistence().stores },
    })
    const session = await host.open(
      defineHarness({
        name: 'middleware-tool-approval',
        adapter,
        middleware: [
          {
            name: 'adds-deploy',
            onConfig: () => ({
              tools: [deploy.server(async () => ({ ok: true }))],
            }),
          },
        ],
      }),
      { threadId: 't-1' },
    )
    const paused = await session.send('Ship it.', { inputId: 'ship' })
    await session.resolve({
      resume: [
        {
          interruptId: paused.interrupts?.[0]?.id ?? '',
          status: 'resolved',
          payload: { approved: true },
        },
      ],
      inputId: 'approve',
    })
    expect(await session.settled({ inputId: 'approve' })).toMatchObject({
      outcome: 'completed',
    })
    expect(calls).toHaveLength(2)
    await host.close()
  })

  it('keeps the interrupt when the resume fails validation, so a correct resolve continues the turn', async () => {
    const { adapter, calls } = mockAdapter([
      () => toolCall('openScreen', { route: '/settings' }),
      () => text('Opened it.'),
    ])
    const host = createHarnessHost({ persistence: persistenceFor() })
    const session = await host.open(
      defineHarness({
        name: 'test/bad-resume',
        adapter,
        tools: [openScreen],
      }),
      {
        threadId: 't1',
      },
    )
    const turn = await session.send('Open settings.')
    const interruptId = turn.interrupts?.[0]?.id
    if (!interruptId) throw new Error('The turn did not stop for the tool.')

    // A client tool needs a result, not `true`.
    await session.resolve({
      resume: [{ interruptId, status: 'resolved', payload: true }],
      inputId: 'wrong',
    })
    expect(await session.settled({ inputId: 'wrong' })).toMatchObject({
      outcome: 'failed',
    })
    expect(session.snapshot()).toMatchObject({
      status: 'requires_action',
      pendingWaits: [{ waitId: interruptId, turn: true }],
    })

    const right = await session.resolve({
      resume: [{ interruptId, status: 'resolved', payload: { opened: true } }],
      inputId: 'right',
    })
    expect(right.status).toBe('accepted')
    expect(await session.settled({ inputId: 'right' })).toMatchObject({
      outcome: 'completed',
    })
    expect(calls).toHaveLength(2)
    expect(turnInterrupts(session.snapshot())).toEqual([])
    await host.close()
  })

  it("gives the turn after a resolve the input's context, also after a restart", async () => {
    const seen: Array<unknown> = []
    const probe = toolDefinition({
      name: 'probe',
      description: 'Probe. Needs approval.',
      needsApproval: true,
      inputSchema: z.object({}),
    }).server((_input, toolContext) => {
      seen.push(toolContext?.context)
      return Promise.resolve({ ok: true })
    })
    const persistence = persistenceFor()
    const open = (replies: Array<Reply>) => {
      const host = createHarnessHost({ persistence })
      const harness = defineHarness({
        name: 'test/resume-context',
        adapter: mockAdapter(replies).adapter,
        tools: [probe],
      })
      return { host, session: host.open(harness, { threadId: 't1' }) }
    }

    const first = open([() => toolCall('probe', {})])
    const turn = await (
      await first.session
    ).send('Probe.', { context: { screen: 'settings' } })
    const interruptId = turn.interrupts?.[0]?.id
    if (!interruptId) throw new Error('The turn did not stop for the approval.')
    await first.host.close()

    const second = open([() => text('Done.')])
    const session = await second.session
    await session.resolve({
      resume: [{ interruptId, status: 'resolved', payload: true }],
      inputId: 'approve',
    })
    expect(await session.settled({ inputId: 'approve' })).toMatchObject({
      outcome: 'completed',
    })
    // The harness adds the run of the turn to the context.
    expect(seen).toEqual([
      { screen: 'settings', run: expect.objectContaining({ threadId: 't1' }) },
    ])
    await second.host.close()
  })

  it('refuses a new message while the thread waits for interrupts', async () => {
    const deploy = toolDefinition({
      name: 'deploy',
      description: 'Deploy. Needs approval.',
      needsApproval: true,
      inputSchema: z.object({ env: z.string() }),
    }).server(async () => ({ ok: true }))
    const { adapter } = mockAdapter([() => toolCall('deploy', { env: 'prod' })])
    const host = createHarnessHost({ persistence: persistenceFor() })
    const session = await host.open(
      defineHarness({ name: 'test/waits', adapter, tools: [deploy] }),
      {
        threadId: 't1',
      },
    )
    const turn = await session.send('Deploy.')
    expect(turn.interrupts).toHaveLength(1)

    expect(
      await session.send('And then?', { mode: 'followUp' }).receipt,
    ).toMatchObject({
      status: 'rejected',
      reason: 'pending_interrupts',
    })
    expect(session.snapshot().status).toBe('requires_action')
    await host.close()
  })

  it('runs a message queued behind a turn that stops for an approval after the answer', async () => {
    const execute = vi.fn(async () => ({ ok: true }))
    const deploy = toolDefinition({
      name: 'deploy',
      description: 'Deploy. Needs approval.',
      needsApproval: true,
      inputSchema: z.object({ env: z.string() }),
    }).server(execute)
    const held = gate()
    const { adapter, calls } = mockAdapter([
      () =>
        (async function* () {
          await held.opened
          yield* toolCall('deploy', { env: 'prod' })
        })(),
      () => text('Deployed.'),
      () => text('You are welcome.'),
    ])
    const host = createHarnessHost({ persistence: memoryPersistence() })
    const session = await host.open(
      defineHarness({
        name: 'test/queued-at-approval',
        adapter,
        tools: [deploy],
      }),
      {
        threadId: 't1',
      },
    )

    const turn = session.send('Deploy.')
    await waitFor(() => expect(calls).toHaveLength(1))
    // Queued while the turn runs, before it stops for the approval.
    const queued = session.send('Thanks.', { inputId: 'queued' })
    await queued.receipt
    held.open()
    expect((await turn).interrupts).toHaveLength(1)

    // The queued message waits for the answer: it does not run, and the
    // thread still waits for the approval.
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(calls).toHaveLength(1)
    expect(session.snapshot().status).toBe('requires_action')
    // A message sent after the stop is refused, as with nothing queued.
    expect(await session.send('And then?').receipt).toMatchObject({
      status: 'rejected',
      reason: 'pending_interrupts',
    })

    const interruptId = turnInterrupts(session.snapshot())[0]?.id ?? ''
    await session.resolve({
      resume: [{ interruptId, status: 'resolved', payload: true }],
    })
    expect(await queued).toEqual({ text: 'You are welcome.', media: [] })
    expect(await session.settled({ inputId: 'queued' })).toMatchObject({
      outcome: 'completed',
    })
    expect(execute).toHaveBeenCalledTimes(1)
    expect(messageTexts(calls[2]).at(-1)).toBe('Thanks.')
    await host.close()
  })

  it('runs a message queued behind a turn that stops for an interrupt after the interrupt expires', async () => {
    let isAsked = false
    const asker: AnyChatMiddleware = {
      name: 'test/review',
      onInterruptBoundary: (run) => {
        if (run.phase !== 'beforeTools' || isAsked) return undefined
        isAsked = true
        return {
          interrupts: [
            review.interrupt({
              key: 'review-1',
              reason: 'review',
              message: 'Review the plan.',
              expiresAt: new Date(Date.now() + 300).toISOString(),
            }),
          ],
        }
      },
    }
    const remove = toolDefinition({
      name: 'remove',
      description: 'Remove a file',
      inputSchema: z.object({ path: z.string() }),
    }).server(() => Promise.resolve({ removed: true }))
    const held = gate()
    const { adapter, calls } = mockAdapter([
      () =>
        (async function* () {
          await held.opened
          yield* toolCall('remove', { path: 'a' })
        })(),
      () => text('You are welcome.'),
    ])
    const host = createHarnessHost({ persistence: memoryPersistence() })
    const session = await host.open(
      defineHarness({
        name: 'test/queued-at-expiry',
        adapter,
        tools: [remove],
        interrupts: [review],
        middleware: [asker],
      }),
      { threadId: 't1' },
    )

    const turn = session.send('Clean up.')
    await waitFor(() => expect(calls).toHaveLength(1))
    const queued = session.send('Thanks.', { inputId: 'queued' })
    await queued.receipt
    held.open()
    expect((await turn).interrupts).toHaveLength(1)

    // The interrupt expires unanswered: the queued message runs.
    expect(await queued).toEqual({ text: 'You are welcome.', media: [] })
    expect(messageTexts(calls[1]).at(-1)).toBe('Thanks.')
    await host.close()
  })

  it('goes idle when a turn stops for an approval with nothing queued', async () => {
    const deploy = toolDefinition({
      name: 'deploy',
      description: 'Deploy. Needs approval.',
      needsApproval: true,
      inputSchema: z.object({ env: z.string() }),
    }).server(async () => ({ ok: true }))
    const held = gate()
    const { adapter, calls } = mockAdapter([
      () =>
        (async function* () {
          await held.opened
          yield* toolCall('deploy', { env: 'prod' })
        })(),
    ])
    const host = createHarnessHost({ persistence: memoryPersistence() })
    const session = await host.open(
      defineHarness({
        name: 'test/idle-at-approval',
        adapter,
        tools: [deploy],
      }),
      { threadId: 't1' },
    )

    const turn = session.send('Deploy.')
    await waitFor(() => expect(calls).toHaveLength(1))
    // Asked while the turn runs, so it waits for the turn's end.
    const idle = session.whenIdle({ signal: AbortSignal.timeout(2_000) })
    held.open()
    expect((await turn).interrupts).toHaveLength(1)
    await expect(idle).resolves.toBeUndefined()
    await host.close()
  })

  it('goes idle when the last prompt queued behind an approval is cancelled', async () => {
    const deploy = toolDefinition({
      name: 'deploy',
      description: 'Deploy. Needs approval.',
      needsApproval: true,
      inputSchema: z.object({ env: z.string() }),
    }).server(async () => ({ ok: true }))
    const held = gate()
    const { adapter, calls } = mockAdapter([
      () =>
        (async function* () {
          await held.opened
          yield* toolCall('deploy', { env: 'prod' })
        })(),
    ])
    const host = createHarnessHost({ persistence: memoryPersistence() })
    const session = await host.open(
      defineHarness({
        name: 'test/cancel-queued-at-approval',
        adapter,
        tools: [deploy],
      }),
      { threadId: 't1' },
    )

    const turn = session.send('Deploy.')
    await waitFor(() => expect(calls).toHaveLength(1))
    const queued = session.send('Thanks.', { inputId: 'queued' })
    await queued.receipt
    held.open()
    expect((await turn).interrupts).toHaveLength(1)
    const idle = session.whenIdle({ signal: AbortSignal.timeout(2_000) })
    await session.cancel({ operationId: queued.id })
    await expect(idle).resolves.toBeUndefined()
    expect(calls).toHaveLength(1)
    expect(await session.settled({ inputId: 'queued' })).toMatchObject({
      outcome: 'aborted',
    })
    await host.close()
  })

  it('does not cancel a resume that starts while an interrupt expires', async () => {
    let isAsked = false
    const asker: AnyChatMiddleware = {
      name: 'test/review',
      onInterruptBoundary: (run) => {
        if (run.phase !== 'beforeTools' || isAsked) return undefined
        isAsked = true
        return {
          interrupts: [
            review.interrupt({
              key: 'review-1',
              reason: 'review',
              message: 'Review the plan.',
              expiresAt: new Date(Date.now() + 30_000).toISOString(),
            }),
          ],
        }
      },
    }
    const execute = vi.fn(async () => ({ removed: true }))
    const remove = toolDefinition({
      name: 'remove',
      description: 'Remove a file',
      inputSchema: z.object({ path: z.string() }),
    }).server(execute)
    const held = gate()
    const { adapter, calls } = mockAdapter([
      () =>
        (async function* () {
          await held.opened
          yield* toolCall('remove', { path: 'a' })
        })(),
      () => text('Removed.'),
      () => text('You are welcome.'),
    ])
    const host = createHarnessHost({ persistence: memoryPersistence() })
    const session = await host.open(
      defineHarness({
        name: 'test/resume-during-expiry',
        adapter,
        tools: [remove],
        interrupts: [review],
        middleware: [asker],
      }),
      { threadId: 't1' },
    )

    const turn = session.send('Clean up.')
    await waitFor(() => expect(calls).toHaveLength(1))
    const queued = session.send('Thanks.', { inputId: 'queued' })
    await queued.receipt
    held.open()
    const interruptId = (await turn).interrupts?.[0]?.id ?? ''
    // The schedule is not due yet. Jump the clock only while expiry decides,
    // so chat() still accepts the answer.
    const realNow = Date.now
    let jump = false
    Date.now = () => realNow() + (jump ? 60_000 : 0)
    const internal = session as unknown as {
      writer: { own: () => Promise<boolean> }
      drain: () => void
      runDueSchedules: () => Promise<void>
    }
    const own = internal.writer.own.bind(internal.writer)
    const drain = internal.drain.bind(internal)
    let holdDrain = false
    internal.drain = () => {
      if (!holdDrain) drain()
    }
    let seen = 0
    internal.writer.own = () => {
      seen += 1
      const call = seen
      return own().then(async (ok) => {
        // The second own() is expireInterrupted, after the schedule takes the log.
        // Hold drain so the answer stays queued until expiry decides.
        if (call === 2) {
          jump = false
          holdDrain = true
          await session.resolve({
            resume: [
              {
                interruptId,
                status: 'resolved',
                payload: { ok: true },
              },
            ],
            inputId: 'answer',
          })
          holdDrain = false
        }
        return ok
      })
    }
    jump = true
    try {
      await internal.runDueSchedules()
      drain()
      expect(await queued).toEqual({ text: 'You are welcome.', media: [] })
    } finally {
      jump = false
      Date.now = realNow
      internal.writer.own = own
      internal.drain = drain
    }
    expect(seen).toBeGreaterThanOrEqual(2)
    expect(execute).toHaveBeenCalledTimes(1)
    expect(messageTexts(calls[2]).at(-1)).toBe('Thanks.')
    await host.close()
  })

  it('does not bring the interrupt back when the turn fails after the resume ran', async () => {
    const execute = vi.fn(async () => ({ ok: true }))
    const deploy = toolDefinition({
      name: 'deploy',
      description: 'Deploy. Needs approval.',
      needsApproval: true,
      inputSchema: z.object({ env: z.string() }),
    }).server(execute)
    const { adapter } = mockAdapter([
      () => toolCall('deploy', { env: 'prod' }),
      fails,
    ])
    const host = createHarnessHost({ persistence: persistenceFor() })
    const session = await host.open(
      defineHarness({
        name: 'test/late-failure',
        adapter,
        tools: [deploy],
      }),
      {
        threadId: 't1',
      },
    )
    const turn = await session.send('Deploy.')
    const interruptId = turn.interrupts?.[0]?.id
    if (!interruptId) throw new Error('The turn did not stop for approval.')

    await session.resolve({
      resume: [{ interruptId, status: 'resolved', payload: true }],
      inputId: 'approve',
    })
    expect(await session.settled({ inputId: 'approve' })).toMatchObject({
      outcome: 'failed',
    })
    expect(execute).toHaveBeenCalledTimes(1)
    expect(turnInterrupts(session.snapshot())).toEqual([])
    expect(
      await session.resolve({
        resume: [{ interruptId, status: 'resolved', payload: true }],
      }),
    ).toMatchObject({ status: 'rejected', reason: 'no_pending_interrupts' })
    await host.close()
  })

  it('does not bring the interrupt back after a restart when the turn failed after the resume ran', async () => {
    const execute = vi.fn(async () => ({ ok: true }))
    const deploy = toolDefinition({
      name: 'deploy',
      description: 'Deploy. Needs approval.',
      needsApproval: true,
      inputSchema: z.object({ env: z.string() }),
    }).server(execute)
    const { adapter } = mockAdapter([
      () => toolCall('deploy', { env: 'prod' }),
      fails,
    ])
    const harness = defineHarness({
      name: 'test/late-failure-restart',
      adapter,
      tools: [deploy],
    })
    const persistence = persistenceFor()
    const first = createHarnessHost({ persistence })
    const session = await first.open(harness, { threadId: 't1' })
    const turn = await session.send('Deploy.')
    const interruptId = turn.interrupts?.[0]?.id
    if (!interruptId) throw new Error('The turn did not stop for approval.')
    await session.resolve({
      resume: [{ interruptId, status: 'resolved', payload: true }],
      inputId: 'approve',
    })
    expect(await session.settled({ inputId: 'approve' })).toMatchObject({
      outcome: 'failed',
    })
    await first.close()

    // A new host on the same storage, like a restart.
    const second = createHarnessHost({ persistence })
    const reopened = await second.open(harness, { threadId: 't1' })
    expect(turnInterrupts(reopened.snapshot())).toEqual([])
    expect(
      await reopened.resolve({
        resume: [{ interruptId, status: 'resolved', payload: true }],
      }),
    ).toMatchObject({ status: 'rejected', reason: 'no_pending_interrupts' })
    expect(execute).toHaveBeenCalledTimes(1)
    await second.close()
  })

  it('accepts a resolve sent on RUN_FINISHED, while the interrupted turn still ends', async () => {
    const execute = vi.fn(async () => ({ ok: true }))
    const deploy = toolDefinition({
      name: 'deploy',
      description: 'Deploy. Needs approval.',
      needsApproval: true,
      inputSchema: z.object({ env: z.string() }),
    }).server(execute)
    // A run plugin whose cleanup waits, so the turn is still active after RUN_FINISHED.
    const cleanup = gate()
    const release = gate()
    const slowCleanup = definePlugin({
      name: 'test/slow-cleanup',
      lifetime: 'turn',
      setup: async (ctx) => {
        await ctx.resources.acquire(
          () => undefined,
          async () => {
            cleanup.open()
            await release.opened
          },
        )
      },
    })
    const { adapter, calls } = mockAdapter([
      () => toolCall('deploy', { env: 'prod' }),
      () => text('Deployed.'),
    ])
    const host = createHarnessHost({ persistence: persistenceFor() })
    const session = await host.open(
      defineHarness({
        name: 'test/resolve-on-finished',
        adapter,
        tools: [deploy],
        plugins: () => [slowCleanup],
      }),
      {
        threadId: 't1',
      },
    )

    const turn = session.send('Deploy.')
    let interruptId = ''
    for await (const { operationId, event } of session.events()) {
      if (operationId !== turn.id) continue
      if (
        event.type === EventType.RUN_FINISHED &&
        event.outcome?.type === 'interrupt'
      ) {
        interruptId = event.outcome.interrupts[0]?.id ?? ''
        break
      }
    }
    await cleanup.opened
    expect(turnInterrupts(session.snapshot())).toMatchObject([
      { id: interruptId },
    ])
    const receipt = await session.resolve({
      resume: [{ interruptId, status: 'resolved', payload: true }],
      inputId: 'approve',
    })
    expect(receipt.status).toBe('accepted')
    release.open()

    expect((await turn).interrupts).toHaveLength(1)
    expect(await session.settled({ inputId: 'approve' })).toMatchObject({
      outcome: 'completed',
      operationId: receipt.operationId,
    })
    expect(execute).toHaveBeenCalledTimes(1)
    expect(calls).toHaveLength(2)
    expect(session.snapshot()).toMatchObject({
      status: 'idle',
      pendingWaits: [],
    })
    await host.close()
  })
})

describe('a resolve and a waiting steer', () => {
  it('runs the resolve before a steer that the interrupted turn never reached', async () => {
    const execute = vi.fn(async () => ({ ok: true }))
    const deploy = toolDefinition({
      name: 'deploy',
      description: 'Deploy. Needs approval.',
      needsApproval: true,
      inputSchema: z.object({ env: z.string() }),
    }).server(execute)
    const held = gate()
    const cleanup = gate()
    const release = gate()
    const slowCleanup = definePlugin({
      name: 'test/slow-cleanup',
      lifetime: 'turn',
      setup: async (ctx) => {
        await ctx.resources.acquire(
          () => undefined,
          async () => {
            cleanup.open()
            await release.opened
          },
        )
      },
    })
    const { adapter, calls } = mockAdapter([
      () =>
        (async function* () {
          await held.opened
          yield* toolCall('deploy', { env: 'prod' })
        })(),
      () => text('Deployed.'),
      () => text('Steered.'),
    ])
    const host = createHarnessHost({ persistence: memoryPersistence() })
    const session = await host.open(
      defineHarness({
        name: 'test/resolve-before-steer',
        adapter,
        tools: [deploy],
        plugins: () => [slowCleanup],
      }),
      {
        threadId: 't1',
      },
    )

    const turn = session.send('Deploy.')
    await waitFor(() => expect(calls).toHaveLength(1))
    const steer = session.send('And tell me.', {
      busy: 'steer',
      inputId: 'steer',
    })
    await steer.receipt
    held.open()
    await cleanup.opened
    const interruptId = turnInterrupts(session.snapshot())[0]?.id ?? ''
    await session.resolve({
      resume: [{ interruptId, status: 'resolved', payload: true }],
      inputId: 'approve',
    })
    release.open()

    await turn
    expect(await session.settled({ inputId: 'approve' })).toMatchObject({
      outcome: 'completed',
    })
    expect(await steer).toEqual({ text: 'Steered.', media: [] })
    expect(execute).toHaveBeenCalledTimes(1)
    expect(messageTexts(calls[2]).at(-1)).toBe('And tell me.')
    await host.close()
  })
})

describe("prompt({ busy: 'steer' })", () => {
  it('answers with the running turn, which the prompt joins', async () => {
    const first = gate()
    const { adapter, calls } = mockAdapter([
      after(first.opened, 'First.'),
      () => text('Second.'),
    ])
    const host = createHarnessHost({ persistence: memoryPersistence() })
    const session = await host.open(
      defineHarness({ name: 'test/steer-receipt', adapter }),
      {
        threadId: 't1',
      },
    )

    const turn = session.send('Start.')
    await waitFor(() => expect(calls).toHaveLength(1))
    const joined = session.send('Steer by prompt.', {
      busy: 'steer',
      inputId: 'by-prompt',
    })
    const receipt = await joined.receipt
    expect(receipt).toEqual({
      inputId: 'by-prompt',
      status: 'accepted',
      operationId: turn.id,
    })
    expect(session.operation(turn.id)).toBe(turn)
    first.open()

    const result = await turn
    expect(result.text).toBe('First.Second.')
    expect(await joined).toEqual(result)
    expect(await session.settled({ inputId: 'by-prompt' })).toMatchObject({
      outcome: 'completed',
      operationId: turn.id,
    })
    await host.close()
  })
})
