import { describe, expect, it } from 'vitest'
import { memoryLogStore } from '@tanstack/ai-persistence'
import { defineAgent, toolDefinition } from '@tanstack/ai'
import { memoryCredentialStore } from '@tanstack/ai/byok/server'
import { z } from 'zod'
import {
  createHarnessHost,
  createHarnessWorker,
  defineHarness,
  definePlugin,
  logIdOf,
} from '../src'
import { mockAdapter, text, toolCall } from './helpers'
import type { LogRecord, LogStore } from '@tanstack/ai-persistence'

// A host whose ownership expires soon after it stops renewing, so the next
// host takes the log over within the test.
const OWNERSHIP = { expiresAfterMs: 600, renewEveryMs: 200 }
const THREAD = 't-agent-end'
const LOG = logIdOf({ logId: THREAD })
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * A log for one host that dies at the first append with a record that
 * `dies` matches: right after it, or (`before`) in its place, so that append
 * never lands. From then on the host's calls never answer, as a process that
 * was killed. `inner` keeps what was appended.
 */
function mortalLog(
  inner: LogStore,
  dies: (record: LogRecord) => boolean,
  at: 'after' | 'before' = 'after',
) {
  const state = { dead: false }
  const log = new Proxy(inner, {
    get(store, name) {
      const value: unknown = Reflect.get(store, name)
      if (typeof value !== 'function') return value
      const method = value as (...args: Array<unknown>) => unknown
      return (...args: Array<unknown>) => {
        if (name === 'subscribe') return method.apply(store, args)
        if (state.dead) return new Promise(() => {})
        const records = (args[0] as { records?: Array<LogRecord> } | undefined)
          ?.records
        const dying = name === 'append' && records?.some(dies) === true
        if (dying && at === 'before') {
          state.dead = true
          return new Promise(() => {})
        }
        const result = method.apply(store, args)
        if (dying) {
          return Promise.resolve(result).then((value) => {
            state.dead = true
            return value
          })
        }
        return result
      }
    },
  })
  return { log, state }
}

type RunUpdate = {
  type: string
  runId?: string
  patch?: { status?: string; error?: { message?: string } }
}
const endsChild = (record: LogRecord) => {
  const { type, runId, patch } = record as RunUpdate
  return (
    type === 'harness.run.update' &&
    /^op-agent[^:]*$/.test(runId ?? '') &&
    patch?.status === 'completed'
  )
}
const marksContinued = (record: LogRecord) => {
  const { type, patch } = record as RunUpdate
  return (
    type === 'harness.run.update' &&
    (patch?.error?.message ?? '').includes('continued this agent run')
  )
}

type EndRecord = {
  type: string
  inputId?: string
  input?: { op?: string }
  status?: string
  outcome?: string
  result?: unknown
}

/** Whether the log holds the agent's completed result and settlement. */
function agentEnd(records: Array<EndRecord>) {
  const agentInput = records.find(
    (record) => record.type === 'harness.input' && record.input?.op === 'agent',
  )
  return {
    result: records.some(
      (record) =>
        record.type === 'harness.agent.result' && record.status === 'completed',
    ),
    settled: records.some(
      (record) =>
        record.type === 'harness.input.settled' &&
        record.inputId === agentInput?.inputId &&
        record.outcome === 'completed',
    ),
  }
}

/**
 * A lead that starts a background `worker` with `runAgainAfterCrash`. Its
 * first host dies as `crash` says; a host that recovers the log must still
 * bring the worker's result to the lead.
 */
async function startWorkerAndCrash(crash: 'end' | 'resume') {
  const inner = memoryLogStore()
  const first = mortalLog(inner, crash === 'end' ? endsChild : () => false)
  let workerCalls = 0
  const worker = defineAgent({
    name: 'worker',
    description: 'works',
    run: async (ctx) => {
      workerCalls += 1
      if (crash === 'resume' && workerCalls === 1) {
        // The first host dies in the worker's model call.
        first.state.dead = true
        await new Promise(() => {})
      }
      return ctx.chat({
        adapter: mockAdapter([() => text('The report.')]).adapter,
        messages: [{ role: 'user', content: 'Work.' }],
        stream: false,
      })
    },
  })
  const delegate = definePlugin({
    name: 'test/delegate',
    setup: (ctx) => ({
      agents: [worker],
      tools: [
        toolDefinition({
          name: 'start',
          description: 'Starts the worker',
          inputSchema: z.object({}),
        }).server(() => {
          ctx.agents.start(worker, undefined, {
            runAgainAfterCrash: true,
            addResultNote: false,
          })
          return Promise.resolve('started')
        }),
      ],
    }),
  })
  const harness = defineHarness({
    name: 'test/agent-end',
    adapter: mockAdapter([() => toolCall('start', {}), () => text('Waiting.')])
      .adapter,
    plugins: () => [delegate],
  })

  const hostA = createHarnessHost({
    persistence: { stores: { log: first.log } },
    ownership: OWNERSHIP,
  })
  const session = await hostA.open(harness, { threadId: THREAD })
  void Promise.resolve(session.send('Start the worker.')).catch(() => {})
  for (let i = 0; i < 100 && !first.state.dead; i++) await sleep(50)
  expect(first.state.dead).toBe(true)
  await sleep(1_200)

  if (crash === 'resume') {
    // The host that recovers the worker dies after it marks the old run as
    // continued and before it starts the new run.
    const second = mortalLog(inner, marksContinued)
    const hostB = createHarnessHost({
      persistence: { stores: { log: second.log } },
      ownership: OWNERSHIP,
    })
    void hostB.resumePending({ harnesses: [harness] }).catch(() => {})
    for (let i = 0; i < 100 && !second.state.dead; i++) await sleep(50)
    expect(second.state.dead).toBe(true)
    await sleep(1_200)
  }

  const host = createHarnessHost({
    persistence: { stores: { log: inner } },
    ownership: OWNERSHIP,
  })
  const workers = createHarnessWorker({
    host,
    harnesses: [harness],
    pollMs: 100,
  })
  try {
    await sleep(2_000)
    const reopened = await host.open(harness, { threadId: THREAD })
    await reopened.recoverPendingWork()
    await sleep(1_000)
    const records = (await inner.read({ logId: LOG })).map(
      (entry) => entry.record as EndRecord,
    )
    return agentEnd(records)
  } finally {
    await workers.stop()
    await host.close()
  }
}

describe('a background agent whose host stops between two appends', () => {
  it('keeps the result when the host stops as the agent ends', async () => {
    expect(await startWorkerAndCrash('end')).toEqual({
      result: true,
      settled: true,
    })
  }, 20_000)

  it('continues the agent when the recovering host stops after marking the old run', async () => {
    expect(await startWorkerAndCrash('resume')).toEqual({
      result: true,
      settled: true,
    })
  }, 20_000)

  it('keeps a secret step answer for the run again when the host stops before the end lands', async () => {
    const inner = memoryLogStore()
    const credentials = memoryCredentialStore()
    const first = mortalLog(inner, endsChild, 'before')
    const asker = defineAgent({
      name: 'asker',
      description: 'Asks for a key',
      run: async (ctx) => {
        const key = await ctx.harness!.step.ask({
          name: 'key',
          message: 'Paste your key',
          schema: z.string(),
          secret: true,
        })
        return `Got ${key.length} characters.`
      },
    })
    const harness = defineHarness({
      name: 'test/agent-end-secret',
      adapter: mockAdapter([]).adapter,
      agents: [asker],
    })
    const hostA = createHarnessHost({
      persistence: { stores: { log: first.log } },
      credentials,
      ownership: OWNERSHIP,
    })
    const session = await hostA.open(harness, { threadId: THREAD })
    const run = session.agents.asker.start(undefined, {
      runAgainAfterCrash: true,
    })
    run.then(
      () => {},
      () => {},
    )
    const wait = await session.waitForRun({
      runId: run.id,
      signal: AbortSignal.timeout(5_000),
    })
    expect(
      await session.answer({ questionId: wait.waitId, value: 'sk-secret' }),
    ).toMatchObject({ status: 'accepted' })
    for (let i = 0; i < 100 && !first.state.dead; i++) await sleep(50)
    expect(first.state.dead).toBe(true)
    await sleep(1_200)

    const host = createHarnessHost({
      persistence: { stores: { log: inner } },
      credentials,
      ownership: OWNERSHIP,
    })
    try {
      const reopened = await host.open(harness, { threadId: THREAD })
      await reopened.recoverPendingWork()
      // Recovery continues the run as a new run, which reads the answer.
      const read = async () =>
        (await inner.read({ logId: LOG })).map(
          (entry) => entry.record as EndRecord,
        )
      for (let i = 0; i < 60; i++) {
        if (agentEnd(await read()).result) break
        await sleep(50)
      }
      const records = await read()
      expect(agentEnd(records)).toEqual({ result: true, settled: true })
      expect(
        records.find((record) => record.type === 'harness.agent.result')
          ?.result,
      ).toBe('Got 9 characters.')
      expect(await credentials.list({ threadId: THREAD })).toEqual([])
    } finally {
      await host.close()
    }
  }, 20_000)
})
