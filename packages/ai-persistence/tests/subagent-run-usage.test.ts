import { describe, expect, it } from 'vitest'
import { EventType, chat, defineAgent } from '@tanstack/ai'
import { fakeText } from '@tanstack/ai/testing'
import type { StreamChunk } from '@tanstack/ai'
import { memoryPersistence, withPersistence } from '../src'

async function lastChunk(stream: AsyncIterable<StreamChunk>) {
  let last: StreamChunk | undefined
  for await (const chunk of stream) last = chunk
  return last
}

function terminalTotal(chunk: StreamChunk | undefined) {
  expect(chunk?.type).toBe(EventType.RUN_FINISHED)
  const usage = chunk?.type === EventType.RUN_FINISHED ? chunk.usage : undefined
  expect(Array.isArray(usage)).toBe(true)
  return Array.isArray(usage)
    ? usage.reduce((total, entry) => total + (entry.totalTokens ?? 0), 0)
    : 0
}

describe('usage of a router-owned run', () => {
  it.each(['exclusive', 'handoff'] as const)(
    'saves the terminal total on the run record (%s)',
    async (strategy) => {
      const persistence = memoryPersistence()
      const childAdapter = fakeText()
      childAdapter.setResponses([{ text: 'child answer' }])
      const parentAdapter = fakeText()
      parentAdapter.setResponses([{ text: 'parent answer' }])
      const child = defineAgent({
        name: 'child',
        description: 'Answers once.',
        run: async (ctx) =>
          chat({
            adapter: childAdapter,
            messages: [{ role: 'user', content: 'hello' }],
            ...ctx.forward,
          }),
      })

      let terminalTotal = 0
      for await (const chunk of chat({
        adapter: parentAdapter,
        messages: [{ role: 'user', content: 'run something' }],
        threadId: 't1',
        runId: 'r1',
        middleware: [withPersistence(persistence)],
        subagents: { agents: [child], strategy, router: () => 'child' },
      })) {
        if (chunk.type === 'RUN_FINISHED' && Array.isArray(chunk.usage)) {
          for (const entry of chunk.usage) {
            terminalTotal += entry.totalTokens ?? 0
          }
        }
      }

      const run = await persistence.stores.runs.get('r1')
      expect(terminalTotal).toBeGreaterThan(0)
      expect(run?.status).toBe('completed')
      expect(run?.usage?.totalTokens).toBe(terminalTotal)
    },
  )

  it('adds only new usage when a suspended routed run resumes', async () => {
    const persistence = memoryPersistence()
    const childAdapter = fakeText()
    childAdapter.setResponses([
      { toolCalls: [{ name: 'confirm', id: 'confirmation', input: {} }] },
      { text: 'Confirmed' },
    ])
    const child = defineAgent({
      name: 'child',
      description: 'Waits for approval.',
      run: (ctx) =>
        chat({
          adapter: childAdapter,
          messages: ctx.messages,
          ...ctx.forward,
          tools: [
            {
              name: 'confirm',
              description: 'Confirm the request.',
              needsApproval: true,
              execute: () => ({ confirmed: true }),
            },
          ],
        }),
    })
    const options = {
      adapter: fakeText(),
      threadId: 't1',
      runId: 'r1',
      middleware: [withPersistence(persistence)],
      subagents: { agents: [child], router: () => 'child' as const },
    }

    const suspended = await lastChunk(
      chat({ ...options, messages: [{ role: 'user', content: 'Confirm' }] }),
    )
    expect(suspended).toMatchObject({
      outcome: {
        type: 'interrupt',
        interrupts: [expect.objectContaining({ id: 'approval_confirmation' })],
      },
    })
    const before = terminalTotal(suspended)
    expect(before).toBeGreaterThan(0)
    expect(await persistence.stores.runs.get('r1')).toMatchObject({
      status: 'interrupted',
      usage: { totalTokens: before },
    })

    const finished = await lastChunk(
      chat({
        ...options,
        messages: [],
        resume: [
          {
            interruptId: 'approval_confirmation',
            status: 'resolved',
            payload: true,
          },
        ],
      }),
    )
    expect(finished).not.toHaveProperty('outcome.type', 'interrupt')
    const after = terminalTotal(finished)
    expect(after).toBeGreaterThan(0)
    expect(childAdapter.state.callCount).toBe(2)
    expect(await persistence.stores.runs.get('r1')).toMatchObject({
      status: 'completed',
      usage: { totalTokens: before + after },
    })
  })

  it('saves the terminal usage when aborted after a child finishes', async () => {
    const persistence = memoryPersistence()
    const abortController = new AbortController()
    const childAdapter = fakeText()
    childAdapter.setResponses([{ text: 'child answer' }])
    const child = defineAgent({
      name: 'child',
      description: 'Answers once.',
      run: (ctx) =>
        chat({ adapter: childAdapter, messages: ctx.messages, ...ctx.forward }),
    })

    let terminal: StreamChunk | undefined
    for await (const chunk of chat({
      adapter: fakeText(),
      messages: [{ role: 'user', content: 'run something' }],
      threadId: 't1',
      runId: 'r1',
      middleware: [withPersistence(persistence)],
      subagents: { agents: [child], router: () => 'child' },
      abortController,
    })) {
      if (chunk.type === EventType.SUBAGENT_FINISHED) abortController.abort()
      terminal = chunk
    }

    expect(terminal).toMatchObject({ outcome: { type: 'cancelled' } })
    const total = terminalTotal(terminal)
    expect(total).toBeGreaterThan(0)
    expect(await persistence.stores.runs.get('r1')).toMatchObject({
      status: 'aborted',
      usage: { totalTokens: total },
    })
  })
})
