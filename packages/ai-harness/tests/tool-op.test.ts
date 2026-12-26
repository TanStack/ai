import { memoryCredentialStore } from '@tanstack/ai/byok/server'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { toolDefinition } from '@tanstack/ai'
import { memoryLogStore, memoryPersistence } from '@tanstack/ai-persistence'
import {
  HARNESS_EVENTS,
  createHarnessHost,
  defineCommand,
  defineHarness,
  definePlugin,
  logIdOf,
} from '../src'
import { applyInput, capabilitiesOf } from '../src/server'
import { permissions } from '../src/first-party/permissions'
import {
  appendToLog,
  gate,
  messageTexts,
  mockAdapter,
  text,
  toolCall,
} from './helpers'
import type { HarnessPlugin, HarnessRunContext } from '../src'
import type { StreamChunk } from '@tanstack/ai'

const fetchStats = toolDefinition({
  name: 'fetch_stats',
  description: 'Deterministic stats for a ticket',
  inputSchema: z.object({ ticketId: z.string() }),
}).server(async ({ ticketId }) => ({ ticketId, count: 42 }))

const secretTool = toolDefinition({
  name: 'secret_tool',
  description: 'Not exposed',
  inputSchema: z.object({}),
}).server(async () => ({ ok: true }))

function setup(plugins: Array<HarnessPlugin> = []) {
  const { adapter, calls } = mockAdapter([() => text('hi')])
  const harness = defineHarness({
    name: 'test/tools',
    adapter,
    tools: [fetchStats, secretTool],
    plugins: () => plugins,
    expose: { tools: ['fetch_stats'] },
  })
  const host = createHarnessHost({ persistence: memoryPersistence() })
  return { harness, host, calls }
}

const types = (events: Array<{ event: { type: string } }>) =>
  events.map(({ event }) => event.type)

describe('{ op: "tool" }', () => {
  it('runs an exposed tool with no model call and keeps the call in the transcript', async () => {
    const { harness, host, calls } = setup()
    const session = await host.open(harness, { threadId: 't-run' })

    const receipt = await applyInput({
      harness,
      session,
      input: {
        op: 'tool',
        name: 'fetch_stats',
        args: { ticketId: 'T-1042' },
        meta: { trigger: 'manual' },
      },
    })
    expect(receipt.status).toBe('accepted')
    const operation = session.operation(receipt.operationId ?? '')
    await operation
    expect(operation?.status()).toBe('completed')
    expect(calls).toHaveLength(0)

    const events: Array<{ event: StreamChunk }> = []
    for await (const entry of operation!.events({ from: '0' })) {
      events.push(entry)
    }
    const start = events.find(
      ({ event }) => event.type === 'TOOL_CALL_START',
    )?.event
    expect(start).toMatchObject({ toolCallName: 'fetch_stats' })
    const injection = events.find(
      ({ event }) =>
        event.type === 'CUSTOM' && event.name === 'tanstack.injection',
    )?.event
    expect(injection).toMatchObject({ value: { trigger: 'manual' } })
    expect(types(events)).toContain('TOOL_CALL_RESULT')

    const transcript = await session.transcript()
    const result = transcript.find((message) => message.role === 'tool')
    expect(JSON.stringify(result?.content)).toContain('T-1042')

    await host.close()
  })

  it('refuses a tool that is not in expose.tools', async () => {
    const { harness, host } = setup()
    const session = await host.open(harness, { threadId: 't-deny' })

    expect(
      await applyInput({
        harness,
        session,
        input: { op: 'tool', name: 'secret_tool' },
      }),
    ).toMatchObject({ status: 'rejected', reason: 'not_exposed' })
    expect(
      await applyInput({
        harness,
        session,
        input: { op: 'tool', name: 'nope' },
      }),
    ).toMatchObject({ status: 'rejected', reason: 'not_exposed' })

    await host.close()
  })

  it('checks the args against the tool input schema', async () => {
    const { harness, host } = setup()
    const session = await host.open(harness, { threadId: 't-bad-args' })

    // Wire args are not typed, so a client can send the wrong shape.
    const receipt = await applyInput({
      harness,
      session,
      input: {
        op: 'tool',
        name: 'fetch_stats',
        args: { wrong: true },
      },
    })
    await session.operation(receipt.operationId ?? '')
    const transcript = await session.transcript()
    const result = transcript.find((message) => message.role === 'tool')
    expect(JSON.stringify(result?.content)).toMatch(/validation/i)

    await host.close()
  })

  it('follows permissions(): a deny rule stops the call', async () => {
    const { harness, host } = setup([
      permissions({ rules: [{ tool: 'fetch_stats', decision: 'deny' }] }),
    ])
    const session = await host.open(harness, { threadId: 't-rules' })

    await session
      .runTool({ name: 'fetch_stats', args: { ticketId: 'T-1' } })
      .then(
        () => {},
        () => {},
      )
    const transcript = await session.transcript()
    const result = transcript.find((message) => message.role === 'tool')
    expect(JSON.stringify(result?.content)).not.toContain('"count":42')

    await host.close()
  })

  it('follows permissions(): an ask rule asks before the call runs', async () => {
    const { harness, host } = setup([
      permissions({ rules: [{ tool: 'fetch_stats', decision: 'ask' }] }),
    ])
    const session = await host.open(harness, { threadId: 't-ask' })

    const operation = session.runTool({
      name: 'fetch_stats',
      args: { ticketId: 'T-2' },
    })
    // The approval is a turn wait at the boundary, answered with `resolve`.
    await vi.waitFor(
      () => expect(session.snapshot().pendingWaits).toHaveLength(1),
      { timeout: 5_000 },
    )
    const [wait] = session.snapshot().pendingWaits
    if (!wait) throw new Error('No approval.')
    expect(wait.kind).toBe('approval')
    const inputId = `answer:${wait.waitId}`
    await session.resolve({
      resume: [
        { interruptId: wait.waitId, status: 'resolved', payload: 'once' },
      ],
      inputId,
    })
    await session.settled({ inputId })
    void operation
    const transcript = await session.transcript()
    const result = transcript.find((message) => message.role === 'tool')
    expect(JSON.stringify(result?.content)).toContain('T-2')

    await host.close()
  })

  it('does not call the model when resolving a runTool turn that stopped for approval', async () => {
    const guarded = toolDefinition({
      name: 'guarded',
      description: 'Needs approval',
      inputSchema: z.object({}),
      needsApproval: true,
    }).server(async () => ({ ok: true }))
    const { adapter, calls } = mockAdapter([() => text('model answered')])
    const harness = defineHarness({
      name: 'test/tools-approval',
      adapter,
      tools: [guarded],
      expose: { tools: ['guarded'] },
    })
    const host = createHarnessHost({ persistence: memoryPersistence() })
    const session = await host.open(harness, {
      threadId: 't-approval-no-model',
    })

    const operation = session.runTool({ name: 'guarded', args: {} })
    await vi.waitFor(
      () => expect(session.snapshot().pendingWaits).toHaveLength(1),
      { timeout: 5_000 },
    )
    const [wait] = session.snapshot().pendingWaits
    if (!wait) throw new Error('No approval wait.')
    const receipt = await session.resolve({
      resume: [{ interruptId: wait.waitId, status: 'resolved', payload: true }],
    })
    const result = await session.operation(receipt.operationId ?? '')
    await operation

    try {
      expect(calls).toHaveLength(0)
      expect(result).toMatchObject({ text: '' })
      expect(
        (await session.transcript()).map((message) => message.role),
      ).toEqual(['assistant', 'tool'])
    } finally {
      await host.close()
    }
  })

  it('does not call the model when rejecting a runTool approval turn', async () => {
    let executed = 0
    const guarded = toolDefinition({
      name: 'guarded',
      description: 'Needs approval',
      inputSchema: z.object({}),
      needsApproval: true,
    }).server(async () => {
      executed += 1
      return { ok: true }
    })
    const { adapter, calls } = mockAdapter([() => text('model answered')])
    const harness = defineHarness({
      name: 'test/tools-reject',
      adapter,
      tools: [guarded],
      expose: { tools: ['guarded'] },
    })
    const host = createHarnessHost({ persistence: memoryPersistence() })
    try {
      for (const [threadId, item] of [
        ['t-approval-reject', { status: 'resolved' as const, payload: false }],
        ['t-approval-cancel', { status: 'cancelled' as const }],
      ] as const) {
        const session = await host.open(harness, { threadId })
        const operation = session.runTool({ name: 'guarded', args: {} })
        await vi.waitFor(
          () => expect(session.snapshot().pendingWaits).toHaveLength(1),
          { timeout: 5_000 },
        )
        const [wait] = session.snapshot().pendingWaits
        if (!wait) throw new Error('No approval wait.')
        const receipt = await session.resolve({
          resume: [{ interruptId: wait.waitId, ...item }],
        })
        const result = await session.operation(receipt.operationId ?? '')
        await operation

        expect(calls).toHaveLength(0)
        expect(executed).toBe(0)
        expect(result).toMatchObject({ text: '' })
        expect(
          (await session.transcript()).map((message) => message.role),
        ).toEqual(['assistant', 'tool'])
      }
    } finally {
      await host.close()
    }
  })

  it('does not call the model when resolving a permissions() ask on runTool', async () => {
    let executed = 0
    const { adapter, calls } = mockAdapter([() => text('model answered')])
    const action = toolDefinition({
      name: 'guarded_perm',
      description: 'Guarded by permissions()',
      inputSchema: z.object({}),
    }).server(async () => {
      executed += 1
      return { ok: true }
    })
    const harness = defineHarness({
      name: 'test/tools-perm-ask',
      adapter,
      tools: [action],
      plugins: () => [
        permissions({ rules: [{ tool: 'guarded_perm', decision: 'ask' }] }),
      ],
      expose: { tools: ['guarded_perm'] },
    })
    const host = createHarnessHost({ persistence: memoryPersistence() })
    try {
      for (const [threadId, payload, expectRuns] of [
        ['t-perm-approve', 'once', 1],
        ['t-perm-reject', 'reject', 1],
      ] as const) {
        const session = await host.open(harness, { threadId })
        const operation = session.runTool({ name: 'guarded_perm', args: {} })
        await vi.waitFor(
          () => expect(session.snapshot().pendingWaits).toHaveLength(1),
          { timeout: 5_000 },
        )
        const [wait] = session.snapshot().pendingWaits
        if (!wait) throw new Error('No approval wait.')
        const receipt = await session.resolve({
          resume: [{ interruptId: wait.waitId, status: 'resolved', payload }],
        })
        const result = await session.operation(receipt.operationId ?? '')
        await operation

        expect(calls).toHaveLength(0)
        expect(executed).toBe(expectRuns)
        expect(result).toMatchObject({ text: '' })
        expect(
          (await session.transcript()).map((message) => message.role),
        ).toEqual(['assistant', 'tool'])
      }
    } finally {
      await host.close()
    }
  })

  it('does not call the model when resolving a runTool approval on a restarted host', async () => {
    let executed = 0
    const guarded = toolDefinition({
      name: 'guarded',
      description: 'Needs approval',
      inputSchema: z.object({ ticketId: z.string() }),
      needsApproval: true,
    }).server(async ({ ticketId }) => {
      executed += 1
      return { ok: true, ticketId }
    })
    const { adapter, calls } = mockAdapter([() => text('model answered')])
    const harness = defineHarness({
      name: 'test/tools-restart-approval',
      adapter,
      tools: [guarded],
      expose: { tools: ['guarded'] },
    })
    const persistence = memoryPersistence()

    const host1 = createHarnessHost({ persistence })
    let waitId: string
    try {
      const session1 = await host1.open(harness, {
        threadId: 't-restart-approval',
      })
      const operation = session1.runTool({
        name: 'guarded',
        args: { ticketId: 'T-99' },
      })
      await vi.waitFor(
        () => expect(session1.snapshot().pendingWaits).toHaveLength(1),
        { timeout: 5_000 },
      )
      const [wait] = session1.snapshot().pendingWaits
      if (!wait) throw new Error('No approval wait.')
      waitId = wait.waitId
      await operation
    } finally {
      await host1.close()
    }

    const host2 = createHarnessHost({ persistence })
    try {
      const session2 = await host2.open(harness, {
        threadId: 't-restart-approval',
      })
      const receipt = await session2.resolve({
        resume: [{ interruptId: waitId, status: 'resolved', payload: true }],
      })
      const result = await session2.operation(receipt.operationId ?? '')

      expect(calls).toHaveLength(0)
      expect(executed).toBe(1)
      expect(result).toMatchObject({ text: '' })
      const transcript = await session2.transcript()
      expect(transcript.map((message) => message.role)).toEqual([
        'assistant',
        'tool',
      ])
      expect(JSON.stringify(transcript)).toContain('T-99')
    } finally {
      await host2.close()
    }
  })

  it('does not call the model on recovery when host stops after consuming runTool approval before run completion', async () => {
    let executed = 0
    const guarded = toolDefinition({
      name: 'guarded',
      description: 'Needs approval',
      inputSchema: z.object({ ticketId: z.string() }),
      needsApproval: true,
    }).server(async ({ ticketId }) => {
      executed += 1
      return { ok: true, ticketId }
    })
    const { adapter, calls } = mockAdapter([() => text('model answered')])
    const harness = defineHarness({
      name: 'test/tools-crash-after-consume',
      adapter,
      tools: [guarded],
      expose: { tools: ['guarded'] },
    })
    const threadId = 't-crash-after-consume'
    const baseLog = memoryLogStore()
    const basePersistence = {
      stores: { log: baseLog, metadata: memoryPersistence().stores.metadata },
    }
    const crashLog = memoryLogStore()
    const resolveInputId = 'resolve-after-consume'

    const host1 = createHarnessHost({ persistence: basePersistence })
    try {
      const session1 = await host1.open(harness, { threadId })
      const operation = session1.runTool({
        name: 'guarded',
        args: { ticketId: 'T-100' },
      })
      await vi.waitFor(
        () => expect(session1.snapshot().pendingWaits).toHaveLength(1),
        { timeout: 5_000 },
      )
      const [wait] = session1.snapshot().pendingWaits
      if (!wait) throw new Error('No approval wait.')
      const receipt = await session1.resolve({
        inputId: resolveInputId,
        resume: [
          { interruptId: wait.waitId, status: 'resolved', payload: true },
        ],
      })
      await session1.operation(receipt.operationId ?? '')
      await operation
    } finally {
      await host1.close()
    }

    const entries = await baseLog.read({
      logId: logIdOf({ logId: threadId }),
    })
    const interruptEndAt = entries.findIndex(
      ({ record }) => record.type === 'harness.interrupt.end',
    )
    expect(interruptEndAt).toBeGreaterThan(-1)
    await appendToLog(
      crashLog,
      { threadId },
      entries.slice(0, interruptEndAt + 1).map(({ record }) => record),
    )

    const host2 = createHarnessHost({
      persistence: {
        stores: {
          log: crashLog,
          metadata: memoryPersistence().stores.metadata,
        },
      },
    })
    try {
      const session2 = await host2.open(harness, { threadId })
      expect(await session2.settled({ inputId: resolveInputId })).toMatchObject(
        { outcome: 'completed' },
      )
      expect(calls).toHaveLength(0)
      expect(executed).toBe(1)
      const transcript = await session2.transcript()
      expect(transcript.map((message) => message.role)).toEqual([
        'assistant',
        'tool',
      ])
      expect(JSON.stringify(transcript)).toContain('T-100')
    } finally {
      await host2.close()
    }
  })

  it('does not call the model when resolving a sign-in after crash before keepInterrupted saves tool', async () => {
    const seen: Array<string> = []
    const guardedAuth = toolDefinition({
      name: 'guarded_auth',
      description: 'Needs approval then auth',
      inputSchema: z.object({ ticketId: z.string() }),
    }).server<HarnessRunContext>(async ({ ticketId }, ctx) => {
      const credential = await ctx.context.run.credentials.require('github', {
        wait: true,
      })
      seen.push(credential.type === 'api_key' ? credential.value : '')
      return { ok: true, ticketId }
    })
    const authPlugin = definePlugin({
      name: 'test/run-tool-auth',
      setup: () => ({
        commands: {
          'connect:github': defineCommand({
            description: 'Sign in to GitHub',
            run: async (_input, command) => {
              await command.credentials.set({
                id: 'github',
                credential: {
                  type: 'api_key',
                  value: `${command.user?.id}-key`,
                },
              })
              return 'Connected.'
            },
          }),
        },
      }),
    })
    const { adapter, calls } = mockAdapter([() => text('model answered')])
    const harness = defineHarness({
      name: 'test/tools-crash-second-interrupt',
      adapter,
      tools: [guardedAuth],
      plugins: () => [
        permissions({ rules: [{ tool: 'guarded_auth', decision: 'ask' }] }),
        authPlugin,
      ],
      expose: { tools: ['guarded_auth'] },
    })
    const threadId = 't-crash-second-interrupt'
    const user = { id: 'user-1' }
    const baseLog = memoryLogStore()
    const metadata = memoryPersistence().stores.metadata
    const basePersistence = {
      stores: { log: baseLog, metadata },
    }
    const crashLog = memoryLogStore()
    const resolveApprovalId = 'resolve-approval'

    const host1 = createHarnessHost({ persistence: basePersistence })
    try {
      const session1 = await host1.open(harness, { threadId, user })
      const operation = session1.runTool({
        name: 'guarded_auth',
        args: { ticketId: 'T-200' },
      })
      await vi.waitFor(
        () => expect(session1.snapshot().pendingWaits).toHaveLength(1),
        { timeout: 5_000 },
      )
      const [approvalWait] = session1.snapshot().pendingWaits
      if (!approvalWait) throw new Error('No approval wait.')
      const receipt = await session1.resolve({
        inputId: resolveApprovalId,
        resume: [
          {
            interruptId: approvalWait.waitId,
            status: 'resolved',
            payload: 'always',
          },
        ],
      })
      await session1.operation(receipt.operationId ?? '')
      await operation
    } finally {
      await host1.close()
    }

    const entries = await baseLog.read({
      logId: logIdOf({ logId: threadId }),
    })
    const secondInterruptAt = entries.findLastIndex(
      ({ record }) => record.type === 'harness.interrupt',
    )
    expect(secondInterruptAt).toBeGreaterThan(-1)
    await appendToLog(
      crashLog,
      { threadId },
      entries.slice(0, secondInterruptAt + 1).map(({ record }) => record),
    )

    const host2 = createHarnessHost({
      persistence: {
        stores: {
          log: crashLog,
          metadata,
        },
      },
    })
    try {
      const session2 = await host2.open(harness, { threadId, user })
      expect(
        await session2.settled({ inputId: resolveApprovalId }),
      ).toMatchObject({ outcome: 'interrupted' })
      expect(session2.snapshot().pendingWaits).toMatchObject([
        { kind: 'sign-in' },
      ])
      const signInSettled = (async () => {
        for await (const { event } of session2.events({
          from: session2.snapshot().cursor,
        })) {
          if (
            event.type !== 'CUSTOM' ||
            event.name !== HARNESS_EVENTS.inputSettled
          ) {
            continue
          }
          const value = event.value as { inputId: string; outcome: string }
          if (value.inputId.startsWith('sign-in:')) return value
        }
        throw new Error('The session closed.')
      })()
      await session2.runCommand({ name: 'connect:github' })
      expect(await signInSettled).toMatchObject({ outcome: 'completed' })
      expect(calls).toHaveLength(0)
      expect(seen).toEqual(['user-1-key'])
      const transcript = await session2.transcript()
      expect(transcript.map((message) => message.role)).toEqual([
        'assistant',
        'tool',
      ])
      expect(JSON.stringify(transcript)).toContain('T-200')
    } finally {
      await host2.close()
    }
  })

  it('restores the initiating user when recovering a shared-thread runTool() approval resolve', async () => {
    const seen: Array<string> = []
    const guardedAuth = toolDefinition({
      name: 'guarded_auth',
      description: 'Needs approval then auth',
      inputSchema: z.object({ ticketId: z.string() }),
    }).server<HarnessRunContext>(async ({ ticketId }, ctx) => {
      const credential = await ctx.context.run.credentials.require('github', {
        wait: true,
      })
      seen.push(credential.type === 'api_key' ? credential.value : '')
      return { ok: true, ticketId }
    })
    const authPlugin = definePlugin({
      name: 'test/run-tool-shared-auth',
      setup: () => ({
        commands: {
          'connect:github': defineCommand({
            description: 'Sign in to GitHub',
            run: async (_input, command) => {
              await command.credentials.set({
                id: 'github',
                credential: {
                  type: 'api_key',
                  value: `${command.user?.id}-key`,
                },
              })
              return 'Connected.'
            },
          }),
        },
      }),
    })
    const { adapter, calls } = mockAdapter([() => text('model answered')])
    const harness = defineHarness({
      name: 'test/tools-crash-shared-identity',
      adapter,
      tools: [guardedAuth],
      plugins: () => [
        permissions({ rules: [{ tool: 'guarded_auth', decision: 'ask' }] }),
        authPlugin,
      ],
      expose: { tools: ['guarded_auth'] },
    })
    const threadId = 't-crash-shared-identity'
    const member = { id: 'user-1' }
    const approver = { id: 'approver-2' }
    const opener = { id: 'opener-3' }
    const baseLog = memoryLogStore()
    const metadata = memoryPersistence().stores.metadata
    const credentials = memoryCredentialStore()
    const basePersistence = {
      stores: { log: baseLog, metadata },
    }
    const crashLog = memoryLogStore()
    const resolveApprovalId = 'resolve-approval-shared'

    const host1 = createHarnessHost({
      persistence: basePersistence,
      credentials,
    })
    try {
      // Pre-populate approver's credential while leaving member unconnected.
      const approverSetup = await host1.open(harness, {
        threadId: 'approver-setup',
        user: approver,
      })
      await approverSetup.runCommand({ name: 'connect:github' })

      const session1 = await host1.open(harness, { threadId, user: member })
      const operation = session1.runTool({
        name: 'guarded_auth',
        args: { ticketId: 'T-300' },
      })
      await vi.waitFor(
        () => expect(session1.snapshot().pendingWaits).toHaveLength(1),
        { timeout: 5_000 },
      )
      const [approvalWait] = session1.snapshot().pendingWaits
      if (!approvalWait) throw new Error('No approval wait.')
      const receipt = await applyInput({
        harness,
        session: session1,
        user: approver,
        input: {
          op: 'resolve',
          inputId: resolveApprovalId,
          resume: [
            {
              interruptId: approvalWait.waitId,
              status: 'resolved',
              payload: 'always',
            },
          ],
        },
      })
      await session1.operation(receipt.operationId ?? '')
      await operation
    } finally {
      await host1.close()
    }

    const entries = await baseLog.read({
      logId: logIdOf({ logId: threadId }),
    })
    const secondInterruptAt = entries.findLastIndex(
      ({ record }) => record.type === 'harness.interrupt',
    )
    expect(secondInterruptAt).toBeGreaterThan(-1)
    await appendToLog(
      crashLog,
      { threadId },
      entries.slice(0, secondInterruptAt + 1).map(({ record }) => record),
    )

    const host2 = createHarnessHost({
      persistence: {
        stores: {
          log: crashLog,
          metadata,
        },
      },
      credentials,
    })
    try {
      const session2 = await host2.open(harness, { threadId, user: opener })
      expect(
        await session2.settled({ inputId: resolveApprovalId }),
      ).toMatchObject({ outcome: 'interrupted' })
      const recoveredEntries = await crashLog.read({
        logId: logIdOf({ logId: threadId }),
      })
      const lastInterrupted = recoveredEntries
        .map(({ record }) => record)
        .filter((record) => record.type === 'harness.interrupted')
        .at(-1) as
        | { turn?: { user?: { id: string }; tool?: { name?: string } } | null }
        | undefined
      expect(lastInterrupted?.turn?.user?.id).toBe('user-1')
      expect(lastInterrupted?.turn?.tool?.name).toBe('guarded_auth')
      expect(session2.snapshot().pendingWaits).toMatchObject([
        { kind: 'sign-in' },
      ])
      const signInSettled = (async () => {
        for await (const { event } of session2.events({
          from: session2.snapshot().cursor,
        })) {
          if (
            event.type !== 'CUSTOM' ||
            event.name !== HARNESS_EVENTS.inputSettled
          ) {
            continue
          }
          const value = event.value as { inputId: string; outcome: string }
          if (value.inputId.startsWith('sign-in:')) return value
        }
        throw new Error('The session closed.')
      })()
      await session2.runCommand({ name: 'connect:github', user: member })
      expect(await signInSettled).toMatchObject({ outcome: 'completed' })
      expect(calls).toHaveLength(0)
      expect(seen).toEqual(['user-1-key'])
    } finally {
      await host2.close()
    }
  })

  it('marks the exposed tools in the capabilities document', () => {
    const { harness } = setup()
    const byName = Object.fromEntries(
      capabilitiesOf(harness).tools.items.map((tool) => [
        tool.name,
        tool.exposed,
      ]),
    )
    expect(byName).toEqual({ fetch_stats: true, secret_tool: false })
  })

  it('answers a client input with the real receipt', async () => {
    const { harness, host } = setup()
    const session = await host.open(harness, { threadId: 't-receipt' })

    const input = {
      op: 'tool' as const,
      name: 'fetch_stats',
      args: { ticketId: 'T-7' },
      inputId: 'cron-1',
    }
    const first = await applyInput({ harness, session, input })
    expect(first).toMatchObject({ inputId: 'cron-1', status: 'accepted' })
    // A retry with other args under the same id is a conflict.
    expect(
      await applyInput({
        harness,
        session,
        input: { ...input, args: { ticketId: 'X' } },
      }),
    ).toMatchObject({
      inputId: 'cron-1',
      status: 'rejected',
      reason: 'conflict',
    })

    await host.close()
  })

  it('is refused while interrupts wait, as a prompt is', async () => {
    const risky = toolDefinition({
      name: 'risky',
      description: 'Needs approval',
      inputSchema: z.object({}),
      needsApproval: true,
    }).server(async () => 'done')
    const { adapter } = mockAdapter([() => toolCall('risky', {})])
    const harness = defineHarness({
      name: 'test/tools-interrupted',
      adapter,
      tools: [risky, fetchStats],
    })
    const host = createHarnessHost({ persistence: memoryPersistence() })
    const session = await host.open(harness, { threadId: 't-waiting' })
    await session.send('go')

    const operation = session.runTool({
      name: 'fetch_stats',
      args: { ticketId: 'T-3' },
    })
    expect(await operation.receipt).toMatchObject({
      status: 'rejected',
      reason: 'pending_interrupts',
    })
    await operation.then(
      () => {},
      () => {},
    )
    const transcript = await session.transcript()
    expect(JSON.stringify(transcript)).not.toContain('T-3')

    await host.close()
  })

  it('runs a steer sent during a tool turn as its own turn', async () => {
    const started = gate()
    const release = gate()
    const slow = toolDefinition({
      name: 'slow_sync',
      description: 'Waits for the test',
      inputSchema: z.object({}),
    }).server(async () => {
      started.open()
      await release.opened
      return { synced: true }
    })
    const { adapter, calls } = mockAdapter([() => text('answered')])
    const harness = defineHarness({
      name: 'test/tools-steer',
      adapter,
      tools: [slow],
      expose: { tools: ['slow_sync'] },
    })
    const host = createHarnessHost({ persistence: memoryPersistence() })
    const session = await host.open(harness, { threadId: 't-tool-steer' })

    const operation = session.runTool({ name: 'slow_sync', args: {} })
    await started.opened
    const receipt = await session.send('are you there?', { mode: 'steer' })
      .receipt
    release.open()
    await operation

    // The tool turn did not take the steer, so no model ran in it.
    const toolTurn = await session.settled({
      inputId: (await operation.receipt).inputId ?? '',
    })
    expect(toolTurn.outcome).toBe('completed')
    const steer = await session.settled({ inputId: receipt.inputId })
    expect(steer.outcome).toBe('completed')
    expect(steer.operationId).not.toBe(operation.id)
    expect(calls).toHaveLength(1)
    expect(messageTexts(calls[0]).at(-1)).toBe('are you there?')

    await host.close()
  })

  it('does not attach an earlier runTool() to an unrelated interrupted model turn during stale resolve recovery', async () => {
    const guarded = toolDefinition({
      name: 'guarded',
      description: 'Needs approval',
      inputSchema: z.object({ ticketId: z.string() }),
      needsApproval: true,
    }).server(async ({ ticketId }) => ({ ok: true, ticketId }))
    const { adapter, calls } = mockAdapter([
      () => toolCall('guarded', { ticketId: 'Y-2' }, 'model-call-1'),
      () => text('model continued Y'),
    ])
    const harness = defineHarness({
      name: 'test/tools-stale-resolve-ancestry',
      adapter,
      tools: [guarded],
      expose: { tools: ['guarded'] },
    })
    const threadId = 't-stale-resolve-ancestry'
    const log = memoryLogStore()
    const persistence = {
      stores: { log, metadata: memoryPersistence().stores.metadata },
    }
    const host1 = createHarnessHost({ persistence })
    let xWaitId = ''
    let yWaitId = ''
    try {
      const session1 = await host1.open(harness, { threadId })
      const opX = session1.runTool({
        name: 'guarded',
        args: { ticketId: 'X-1' },
      })
      await vi.waitFor(
        () => expect(session1.snapshot().pendingWaits).toHaveLength(1),
        { timeout: 5_000 },
      )
      const [waitX] = session1.snapshot().pendingWaits
      if (!waitX) throw new Error('No wait for X.')
      xWaitId = waitX.waitId
      const resolvedX = await session1.resolve({
        resume: [{ interruptId: xWaitId, status: 'resolved', payload: true }],
      })
      await session1.operation(resolvedX.operationId ?? '')
      await opX

      // Start a later model-origin turn Y that stops awaiting approval.
      const opY = session1.send('run guarded for Y-2')
      await vi.waitFor(
        () => expect(session1.snapshot().pendingWaits).toHaveLength(1),
        { timeout: 5_000 },
      )
      const [waitY] = session1.snapshot().pendingWaits
      if (!waitY) throw new Error('No wait for Y.')
      yWaitId = waitY.waitId
      await opY
    } finally {
      await host1.close()
    }

    // Simulate a stale resolve for X's already-consumed approval persisted without completion.
    const staleInputId = 'stale-resolve-x'
    const staleOpId = 'stale-op-x'
    await appendToLog(log, { threadId }, [
      {
        type: 'harness.input',
        inputId: staleInputId,
        input: {
          op: 'resolve',
          resume: [{ interruptId: xWaitId, status: 'resolved', payload: true }],
        },
        at: Date.now(),
      },
      {
        type: 'harness.input.applied',
        inputId: staleInputId,
        operationId: staleOpId,
        attempt: 1,
      },
    ])

    const host2 = createHarnessHost({ persistence })
    try {
      const session2 = await host2.open(harness, { threadId })
      await session2.settled({ inputId: staleInputId })
      const entries = await log.read({ logId: logIdOf({ logId: threadId }) })
      const interruptedRecords = entries
        .map(({ record }) => record)
        .filter((record) => record.type === 'harness.interrupted')
      const lastInterrupted = interruptedRecords.at(-1) as
        | { turn?: { tool?: unknown } | null }
        | undefined
      expect(lastInterrupted?.turn?.tool).toBeUndefined()

      // Resolving Y must still continue the model turn (not ToolTurnAdapter from X).
      const callsBefore = calls.length
      const resolvedY = await session2.resolve({
        resume: [{ interruptId: yWaitId, status: 'resolved', payload: true }],
      })
      const resultY = await session2.operation(resolvedY.operationId ?? '')
      expect(calls.length).toBeGreaterThan(callsBefore)
      expect(resultY).toMatchObject({ text: 'model continued Y' })
    } finally {
      await host2.close()
    }
  })

  it('keeps a userless runTool() anonymous when resolved live by a named approver', async () => {
    const observedUsers: Array<string | undefined> = []
    const observedCreds: Array<unknown> = []
    const observedTurns: Array<{
      user?: { id: string }
      sender?: { id: string }
    }> = []
    const guardedCheck = toolDefinition({
      name: 'guarded_check',
      description: 'Needs approval and checks run.user and credentials',
      inputSchema: z.object({ ticketId: z.string() }),
      needsApproval: true,
    }).server<HarnessRunContext>(async ({ ticketId }, ctx) => {
      observedUsers.push(ctx.context.run.user?.id)
      observedCreds.push(await ctx.context.run.credentials.get('github'))
      return { ok: true, ticketId }
    })
    const observerPlugin = definePlugin({
      name: 'test/userless-live-observer',
      setup: () => ({
        commands: {
          'connect:github': defineCommand({
            description: 'Sign in to GitHub',
            run: async (_input, command) => {
              await command.credentials.set({
                id: 'github',
                credential: {
                  type: 'api_key',
                  value: `${command.user?.id}-key`,
                },
              })
              return 'Connected.'
            },
          }),
        },
        onTurnStart: (turn) => {
          observedTurns.push({
            ...(turn.user ? { user: { id: turn.user.id } } : {}),
            ...(turn.sender ? { sender: { id: turn.sender.id } } : {}),
          })
        },
      }),
    })
    const { adapter, calls } = mockAdapter([() => text('model answered')])
    const harness = defineHarness({
      name: 'test/tools-userless-live',
      adapter,
      tools: [guardedCheck],
      plugins: () => [observerPlugin],
      expose: { tools: ['guarded_check'] },
    })
    const approver = { id: 'approver-2' }
    const credentials = memoryCredentialStore()
    const host = createHarnessHost({
      persistence: memoryPersistence(),
      credentials,
    })
    try {
      const approverSetup = await host.open(harness, {
        threadId: 'approver-live-setup',
        user: approver,
      })
      await approverSetup.runCommand({ name: 'connect:github' })

      const session = await host.open(harness, {
        threadId: 't-userless-live',
      })
      const operation = session.runTool({
        name: 'guarded_check',
        args: { ticketId: 'T-401' },
      })
      await vi.waitFor(
        () => expect(session.snapshot().pendingWaits).toHaveLength(1),
        { timeout: 5_000 },
      )
      const [wait] = session.snapshot().pendingWaits
      if (!wait) throw new Error('No approval wait.')

      const receipt = await applyInput({
        harness,
        session,
        user: approver,
        input: {
          op: 'resolve',
          resume: [
            { interruptId: wait.waitId, status: 'resolved', payload: true },
          ],
        },
      })
      const result = await session.operation(receipt.operationId ?? '')
      await operation

      expect(calls).toHaveLength(0)
      expect(result).toMatchObject({ text: '' })
      expect(observedUsers).toEqual([undefined])
      expect(observedCreds).toEqual([null])
      expect(observedTurns).toEqual([{}, { sender: { id: 'approver-2' } }])
    } finally {
      await host.close()
    }
  })

  it('keeps a userless runTool() anonymous across crash recovery when resolved by a named approver', async () => {
    const observedUsers: Array<string | undefined> = []
    const seen: Array<string> = []
    const guardedAuth = toolDefinition({
      name: 'guarded_auth',
      description: 'Needs approval then auth',
      inputSchema: z.object({ ticketId: z.string() }),
    }).server<HarnessRunContext>(async ({ ticketId }, ctx) => {
      observedUsers.push(ctx.context.run.user?.id)
      const credential = await ctx.context.run.credentials.require('github', {
        wait: true,
      })
      seen.push(credential.type === 'api_key' ? credential.value : '')
      return { ok: true, ticketId }
    })
    const authPlugin = definePlugin({
      name: 'test/userless-crash-auth',
      setup: () => ({
        commands: {
          'connect:github': defineCommand({
            description: 'Sign in to GitHub',
            run: async (_input, command) => {
              await command.credentials.set({
                id: 'github',
                credential: {
                  type: 'api_key',
                  value: `${command.user?.id}-key`,
                },
              })
              return 'Connected.'
            },
          }),
        },
      }),
    })
    const { adapter, calls } = mockAdapter([() => text('model answered')])
    const harness = defineHarness({
      name: 'test/tools-userless-crash',
      adapter,
      tools: [guardedAuth],
      plugins: () => [
        permissions({ rules: [{ tool: 'guarded_auth', decision: 'ask' }] }),
        authPlugin,
      ],
      expose: { tools: ['guarded_auth'] },
    })
    const approver = { id: 'approver-2' }
    const credentials = memoryCredentialStore()
    const baseLog = memoryLogStore()
    const metadata = memoryPersistence().stores.metadata
    const resolveApprovalId = 'resolve-userless-approval'

    const threadSecondWait = 't-userless-crash-second-wait'
    const host1 = createHarnessHost({
      persistence: { stores: { log: baseLog, metadata } },
      credentials,
    })
    let firstWaitId = ''
    try {
      const approverSetup = await host1.open(harness, {
        threadId: 'approver-crash-setup',
        user: approver,
      })
      await approverSetup.runCommand({ name: 'connect:github' })

      const session1 = await host1.open(harness, {
        threadId: threadSecondWait,
      })
      const operation = session1.runTool({
        name: 'guarded_auth',
        args: { ticketId: 'T-402' },
      })
      await vi.waitFor(
        () => expect(session1.snapshot().pendingWaits).toHaveLength(1),
        { timeout: 5_000 },
      )
      const [approvalWait] = session1.snapshot().pendingWaits
      if (!approvalWait) throw new Error('No approval wait.')
      firstWaitId = approvalWait.waitId
      const receipt = await applyInput({
        harness,
        session: session1,
        user: approver,
        input: {
          op: 'resolve',
          inputId: resolveApprovalId,
          resume: [
            {
              interruptId: firstWaitId,
              status: 'resolved',
              payload: 'always',
            },
          ],
        },
      })
      await session1.operation(receipt.operationId ?? '')
      await operation
    } finally {
      await host1.close()
    }

    const entries = await baseLog.read({
      logId: logIdOf({ logId: threadSecondWait }),
    })
    const firstInterruptAt = entries.findIndex(
      ({ record }) => record.type === 'harness.interrupt',
    )
    const firstSettledAt = entries.findIndex(
      ({ record }) => record.type === 'harness.input.settled',
    )
    const secondInterruptAt = entries.findLastIndex(
      ({ record }) => record.type === 'harness.interrupt',
    )
    expect(firstInterruptAt).toBeGreaterThan(-1)
    expect(firstSettledAt).toBeGreaterThan(firstInterruptAt)
    expect(secondInterruptAt).toBeGreaterThan(firstSettledAt)

    // 1) Crash before keepInterrupted on the second wait (belongsToInterrupted path).
    const crashSecondLog = memoryLogStore()
    await appendToLog(
      crashSecondLog,
      { threadId: threadSecondWait },
      entries.slice(0, secondInterruptAt + 1).map(({ record }) => record),
    )
    const host2 = createHarnessHost({
      persistence: { stores: { log: crashSecondLog, metadata } },
      credentials,
    })
    try {
      const session2 = await host2.open(harness, {
        threadId: threadSecondWait,
        user: approver,
      })
      expect(
        await session2.settled({ inputId: resolveApprovalId }),
      ).toMatchObject({ outcome: 'interrupted' })
      const recoveredEntries = await crashSecondLog.read({
        logId: logIdOf({ logId: threadSecondWait }),
      })
      const lastInterrupted = recoveredEntries
        .map(({ record }) => record)
        .filter((record) => record.type === 'harness.interrupted')
        .at(-1) as
        | {
            turn?: {
              user?: { id: string }
              anonymous?: boolean
              tool?: { name?: string }
            } | null
          }
        | undefined
      expect(lastInterrupted?.turn?.user).toBeUndefined()
      expect(lastInterrupted?.turn?.anonymous).toBe(true)
      expect(lastInterrupted?.turn?.tool?.name).toBe('guarded_auth')
      expect(seen).toEqual([])
      expect(observedUsers).toEqual([undefined])
      expect(calls).toHaveLength(0)
    } finally {
      await host2.close()
    }

    // 2) Crash with no harness.interrupted record and a pending resolve from approver.
    const crashPendingLog = memoryLogStore()
    await appendToLog(crashPendingLog, { threadId: threadSecondWait }, [
      ...entries
        .slice(0, firstSettledAt + 1)
        .map(({ record }) => record)
        .filter((record) => record.type !== 'harness.interrupted'),
      {
        type: 'harness.input',
        inputId: 'pending-resolve-approver',
        user: approver,
        input: {
          op: 'resolve',
          resume: [
            {
              interruptId: firstWaitId,
              status: 'resolved',
              payload: 'always',
            },
          ],
        },
        at: Date.now(),
      },
    ])
    const host3 = createHarnessHost({
      persistence: { stores: { log: crashPendingLog, metadata } },
      credentials,
    })
    try {
      const session3 = await host3.open(harness, {
        threadId: threadSecondWait,
        user: approver,
      })
      expect(
        await session3.settled({ inputId: 'pending-resolve-approver' }),
      ).toMatchObject({ outcome: 'interrupted' })
      expect(seen).toEqual([])
      expect(observedUsers).toEqual([undefined, undefined])
      expect(calls).toHaveLength(0)
    } finally {
      await host3.close()
    }

    // 3) Crash right after consuming the approval interrupt (resolvedToolContinuation path).
    const crashConsumedLog = memoryLogStore()
    await appendToLog(crashConsumedLog, { threadId: threadSecondWait }, [
      ...entries.slice(0, firstSettledAt + 1).map(({ record }) => record),
      { type: 'harness.interrupted', turn: null },
      {
        type: 'harness.input',
        inputId: 'consumed-resolve-approver',
        user: approver,
        input: {
          op: 'resolve',
          resume: [
            {
              interruptId: firstWaitId,
              status: 'resolved',
              payload: 'always',
            },
          ],
        },
        at: Date.now(),
      },
      {
        type: 'harness.input.applied',
        inputId: 'consumed-resolve-approver',
        operationId: 'op-consumed-resolve',
        attempt: 1,
      },
      {
        type: 'harness.interrupt.end',
        interruptId: firstWaitId,
        status: 'resolved',
        at: Date.now(),
        response: 'always',
      },
    ])
    const host4 = createHarnessHost({
      persistence: { stores: { log: crashConsumedLog, metadata } },
      credentials,
    })
    try {
      const session4 = await host4.open(harness, {
        threadId: threadSecondWait,
        user: approver,
      })
      expect(
        await session4.settled({ inputId: 'consumed-resolve-approver' }),
      ).toMatchObject({ outcome: 'interrupted' })
      expect(seen).toEqual([])
      expect(observedUsers).toEqual([undefined, undefined, undefined])
      expect(calls).toHaveLength(0)
    } finally {
      await host4.close()
    }
  })

  it('types expose.tools and the args from the harness tools', () => {
    expect(() =>
      defineHarness({
        name: 'test/tools-typo',
        tools: [fetchStats],
        // @ts-expect-error `fetch_stat` is not a harness tool.
        expose: { tools: ['fetch_stat'] },
      }),
    ).toThrow(/expose\.tools names "fetch_stat"/)

    const { harness } = setup()
    const host = createHarnessHost({ persistence: memoryPersistence() })
    const check = async () => {
      const session = await host.open(harness, { threadId: 't-types' })
      // @ts-expect-error `ticketId` must be a string.
      void session.runTool({ name: 'fetch_stats', args: { ticketId: 1 } })
      // A plugin tool takes any args.
      void session.runTool({ name: 'plugin_tool', args: { anything: true } })
    }
    expect(check).toBeTypeOf('function')
  })
})
