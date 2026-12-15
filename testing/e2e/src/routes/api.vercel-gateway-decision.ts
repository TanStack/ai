import { createFileRoute } from '@tanstack/react-router'
import { boolean, choice, decide, score } from '@tanstack/ai'
import { createVercelGatewayDecider } from '@tanstack/ai-vercel-gateway'

const LLMOCK_BASE = process.env.LLMOCK_URL || 'http://127.0.0.1:4010'

/**
 * Drives `decide()` with the Vercel AI Gateway decider against
 * `vercelGatewayDecisionMount`, which answers a choice, a score and a
 * boolean question in the gateway answers-record shape.
 */
export const Route = createFileRoute('/api/vercel-gateway-decision')({
  server: {
    handlers: {
      POST: async () => {
        const result = await decide({
          adapter: createVercelGatewayDecider(
            'typesafe-ai/jev',
            'sk-e2e-test-dummy-key',
            { baseURL: LLMOCK_BASE },
          ),
          state:
            'Charged twice for the same invoice. Please refund the extra payment.',
          questions: {
            queue: choice({
              instructions: 'Which team should handle this ticket?',
              options: {
                billing: 'Payments, invoices, refunds',
                tech: 'Bugs, outages, integrations',
                sales: 'Pricing, upgrades, new accounts',
              },
            }),
            urgency: score({
              instructions: 'How urgent is this ticket?',
              levels: ['low', 'medium', 'high'],
            }),
            refund: boolean({
              instructions: 'Is the customer asking for a refund?',
            }),
          },
        })
        return Response.json(result)
      },
    },
  },
})
