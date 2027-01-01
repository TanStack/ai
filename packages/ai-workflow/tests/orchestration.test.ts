import { EventType, defineAgent } from '@tanstack/ai'
import {
  createWorkflow,
  inMemoryRunStore,
  runWorkflow,
} from '@tanstack/workflow-core'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { agentStep, createAIEventPublisher, toAIStream } from '../src'
import type { StreamChunk } from '@tanstack/ai'

describe('Workflow agent steps', () => {
  it('reuses a completed agent result after an approval and an external event', async () => {
    const draft = vi.fn(async (topic: string) => ({
      article: `About ${topic}`,
    }))
    const writer = defineAgent({
      name: 'writer',
      description: 'Drafts an article',
      inputSchema: z.object({ topic: z.string() }),
      outputSchema: z.object({ article: z.string() }),
      run: ({ input }) => draft(input.topic),
    })
    const workflow = createWorkflow({ id: 'publish' }).handler(async (ctx) => {
      const result = await agentStep(ctx, 'draft', writer, {
        topic: 'workflows',
      })
      const review = await ctx.approve({ title: 'Publish?' })
      if (!review.approved) return { published: false }
      const delivery = await ctx.waitForEvent('article.published')
      return { ...result, published: true, delivery }
    })
    const runStore = inMemoryRunStore()
    const first = await collect(runWorkflow({ workflow, runStore, input: {} }))
    const start = first.find((event) => event.type === 'RUN_STARTED')
    const request = first.find((event) => event.type === 'APPROVAL_REQUESTED')
    if (!start || !request) throw new Error('Expected an approval wait')

    const { runId } = start
    const approved = await collect(
      runWorkflow({
        workflow,
        runStore,
        runId,
        approval: { approvalId: request.approvalId, approved: true },
      }),
    )
    expect(approved).toContainEqual(
      expect.objectContaining({
        type: 'SIGNAL_AWAITED',
        name: 'article.published',
      }),
    )

    const finished = await collect(
      runWorkflow({
        workflow,
        runStore,
        runId,
        signalDelivery: {
          signalId: 'delivery-1',
          name: 'article.published',
          payload: { url: '/article' },
        },
      }),
    )
    expect(finished.at(-1)).toMatchObject({
      type: EventType.RUN_FINISHED,
      output: {
        article: 'About workflows',
        published: true,
        delivery: { url: '/article' },
      },
    })
    expect(draft).toHaveBeenCalledExactlyOnceWith('workflows')
  })

  it.each(['cancelled', 'interrupt'] as const)(
    'fails a %s agent without checkpointing partial text',
    async (state) => {
      const agent = defineAgent({
        name: 'writer',
        description: 'Drafts an article',
        run: async function* (ctx): AsyncIterable<StreamChunk> {
          yield {
            type: EventType.TEXT_MESSAGE_CONTENT,
            messageId: 'draft',
            delta: 'partial',
            timestamp: 1,
          }
          yield {
            type: EventType.RUN_FINISHED,
            runId: ctx.runId,
            threadId: ctx.threadId,
            timestamp: 2,
            outcome:
              state === 'cancelled'
                ? { type: state }
                : {
                    type: state,
                    interrupts: [
                      {
                        id: 'approval',
                        reason: 'tool_call',
                        message: 'Approve?',
                      },
                    ],
                  },
          }
        },
      })
      const workflow = createWorkflow({ id: state }).handler((ctx) =>
        agentStep(ctx, 'draft', agent, undefined),
      )
      const events = await collect(
        runWorkflow({ workflow, runStore: inMemoryRunStore(), input: {} }),
      )
      expect(events).toContainEqual(
        expect.objectContaining({ type: 'STEP_FAILED' }),
      )
      expect(events.some(({ type }) => type === 'STEP_FINISHED')).toBe(false)
    },
  )

  it('tags retries independently and checkpoints only the successful result', async () => {
    let calls = 0
    const agent = defineAgent({
      name: 'writer',
      description: 'Drafts an article',
      run: async function* (ctx): AsyncIterable<StreamChunk> {
        yield {
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId: 'draft',
          delta: `attempt ${++calls}`,
          timestamp: 1,
        }
        if (calls === 1) throw new Error('retry')
        yield {
          type: EventType.RUN_FINISHED,
          runId: ctx.runId,
          threadId: ctx.threadId,
          timestamp: 2,
          result: 'final article',
        }
      },
    })
    const workflow = createWorkflow({ id: 'retry' }).handler((ctx) =>
      agentStep(ctx, 'draft', agent, undefined, {
        retry: { maxAttempts: 2, baseMs: 1 },
      }),
    )
    const published: Array<string> = []
    const chunks = await collect(
      toAIStream(
        runWorkflow({
          workflow,
          runStore: inMemoryRunStore(),
          input: {},
          publish: createAIEventPublisher({
            publish: (id) => {
              published.push(id)
            },
          }),
        }),
      ),
    )
    const deltas = chunks.filter(({ type }) => type === 'TEXT_MESSAGE_CONTENT')
    expect(deltas).toMatchObject([
      {
        delta: 'attempt 1',
        metadata: { tanstack: { stepId: 'draft', attempt: 1 } },
      },
      {
        delta: 'attempt 2',
        metadata: { tanstack: { stepId: 'draft', attempt: 2 } },
      },
    ])
    const attempts = chunks.filter(
      (chunk) => chunk.type === EventType.SUBAGENT_STARTED,
    )
    expect(attempts).toHaveLength(2)
    expect(attempts[0]?.subagentRunId).not.toBe(attempts[1]?.subagentRunId)
    expect(chunks.at(-1)).toMatchObject({
      type: EventType.RUN_FINISHED,
      result: 'final article',
    })
    expect(new Set(published).size).toBe(1)
  })

  it('checks output before the step can complete', async () => {
    const agent = defineAgent({
      name: 'writer',
      description: 'Drafts an article',
      outputSchema: z.object({ article: z.string() }),
      run: async () => ({ article: false }),
    })
    const workflow = createWorkflow({ id: 'invalid' }).handler((ctx) =>
      agentStep(ctx, 'draft', agent, undefined),
    )
    const events = await collect(
      runWorkflow({ workflow, runStore: inMemoryRunStore(), input: {} }),
    )
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'STEP_FAILED',
        error: expect.objectContaining({
          message: expect.stringContaining('Invalid agent output'),
        }),
      }),
    )
  })
})

async function collect<T>(source: AsyncIterable<T>): Promise<Array<T>> {
  const values: Array<T> = []
  for await (const value of source) values.push(value)
  return values
}
