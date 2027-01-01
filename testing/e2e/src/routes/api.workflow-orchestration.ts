import { createFileRoute } from '@tanstack/react-router'
import {
  defineAgent,
  EventType,
  toServerSentEventsResponse,
} from '@tanstack/ai'
import { agentStep, toAIStream } from '@tanstack/ai-workflow'
import {
  createWorkflow,
  inMemoryRunStore,
  runWorkflow,
} from '@tanstack/workflow-core'
import { z } from 'zod'
import type { StreamChunk } from '@tanstack/ai'

const writer = defineAgent({
  name: 'writer',
  description: 'Writes a fixed response',
  run: () => fixedAgentStream(),
})

const workflow = createWorkflow({ id: 'e2e-orchestration' }).handler(
  async (ctx) => {
    const draft = await agentStep(ctx, 'draft', writer, undefined)
    const { approved } = await ctx.approve({ title: 'Publish?' })
    if (!approved) return { published: false }
    await ctx.waitForEvent('catalog.published')
    return { draft, published: true }
  },
)
const runStore = inMemoryRunStore()

const commandSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('start') }),
  z.object({
    action: z.literal('approve'),
    runId: z.string(),
    approvalId: z.string(),
  }),
  z.object({ action: z.literal('published'), runId: z.string() }),
])

async function* fixedAgentStream(): AsyncIterable<StreamChunk> {
  yield {
    type: EventType.RUN_STARTED,
    runId: 'inner-model-run',
    threadId: 'inner-model-thread',
    timestamp: Date.now(),
  }
  yield {
    type: EventType.TEXT_MESSAGE_START,
    messageId: 'workflow-message',
    role: 'assistant',
    timestamp: Date.now(),
  }
  yield {
    type: EventType.TEXT_MESSAGE_CONTENT,
    messageId: 'workflow-message',
    delta: 'Workflow-backed response',
    timestamp: Date.now(),
  }
  yield {
    type: EventType.TEXT_MESSAGE_END,
    messageId: 'workflow-message',
    timestamp: Date.now(),
  }
  yield {
    type: EventType.RUN_FINISHED,
    runId: 'inner-model-run',
    threadId: 'inner-model-thread',
    timestamp: Date.now(),
  }
}

export const Route = createFileRoute('/api/workflow-orchestration')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const command = commandSchema.safeParse(
          await request.json().catch(() => null),
        )
        if (!command.success)
          return new Response('Invalid command', { status: 400 })

        const data = command.data
        const options = { workflow, runStore }
        if (data.action === 'start') {
          return toServerSentEventsResponse(
            toAIStream(runWorkflow({ ...options, input: {} })),
          )
        }

        const { runId } = data
        const resume =
          data.action === 'approve'
            ? { approval: { approvalId: data.approvalId, approved: true } }
            : {
                signalDelivery: {
                  signalId: 'catalog-notification',
                  name: 'catalog.published',
                  payload: null,
                },
              }
        return toServerSentEventsResponse(
          toAIStream(runWorkflow({ ...options, runId, ...resume })),
        )
      },
    },
  },
})
