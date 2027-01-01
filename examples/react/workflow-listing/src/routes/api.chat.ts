import { createFileRoute } from '@tanstack/react-router'
import { defineAgent, toServerSentEventsResponse } from '@tanstack/ai'
import { openaiText } from '@tanstack/ai-openai'
import { agentStep, toAIStream } from '@tanstack/ai-workflow'
import {
  createWorkflow,
  inMemoryRunStore,
  runWorkflow,
} from '@tanstack/workflow-core'
import { z } from 'zod'

const listing = z.object({ listing: z.string() })

const writer = defineAgent({
  name: 'listing-writer',
  description: 'Drafts a product listing',
  inputSchema: z.object({ product: z.string() }),
  outputSchema: listing,
  run: (ctx) =>
    ctx.chat({
      adapter: openaiText('gpt-6.3-astra'),
      messages: [
        {
          role: 'user',
          content: `Write a product listing for ${ctx.input.product}.`,
        },
      ],
      outputSchema: listing,
      stream: true,
    }),
})

const listingWorkflow = createWorkflow({
  id: 'publish-listing',
  input: z.object({ product: z.string() }),
}).handler(async (ctx) => {
  const draft = await agentStep(ctx, 'draft-listing', writer, ctx.input)
  const review = await ctx.approve({ title: 'Publish this listing?' })
  if (!review.approved) return { published: false }
  await ctx.waitForEvent('catalog.published')
  return { ...draft, published: true }
})

// ponytail: one process memory. Swap in a shared RunStore for more than one server.
const runStore = inMemoryRunStore()

const commandSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('start'), product: z.string().min(1) }),
  z.object({
    action: z.literal('decide'),
    runId: z.string(),
    approvalId: z.string(),
    approved: z.boolean(),
  }),
  z.object({ action: z.literal('published'), runId: z.string() }),
])

export const Route = createFileRoute('/api/chat')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        if (!process.env.OPENAI_API_KEY) {
          return new Response('Set OPENAI_API_KEY in .env.local', {
            status: 500,
          })
        }
        const command = commandSchema.safeParse(
          await request.json().catch(() => null),
        )
        if (!command.success) {
          return new Response('Invalid command', { status: 400 })
        }

        const data = command.data
        const options = { workflow: listingWorkflow, runStore }
        const events =
          data.action === 'start'
            ? runWorkflow({ ...options, input: { product: data.product } })
            : data.action === 'decide'
              ? runWorkflow({
                  ...options,
                  runId: data.runId,
                  approval: {
                    approvalId: data.approvalId,
                    approved: data.approved,
                  },
                })
              : runWorkflow({
                  ...options,
                  runId: data.runId,
                  signalDelivery: {
                    signalId: 'catalog-notification',
                    name: 'catalog.published',
                    payload: null,
                  },
                })

        return toServerSentEventsResponse(toAIStream(events))
      },
    },
  },
})
