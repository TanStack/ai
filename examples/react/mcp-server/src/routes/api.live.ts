import { createFileRoute } from '@tanstack/react-router'
import { createMCPServer } from '@tanstack/ai-mcp/server'
import { z } from 'zod'

// Two public demo identities. In an app, use the caller your middleware verified.
const alice = { clientId: 'travel', extra: { sub: 'Alice' } }
const enabled = { tools: false, resources: false, prompts: false }
const change = z.object({
  list: z.enum(['tools', 'resources', 'prompts']),
  enabled: z.boolean(),
})

const server = createMCPServer({
  name: 'travel',
  version: '1.0.0',
  sessions: 'reject',
  listChanges: { lists: ['tools', 'resources', 'prompts'] },
  setup(mcp, context) {
    // Recheck access on every request, including tools/call.
    if (context?.user !== 'Alice') return
    if (enabled.tools) {
      mcp.registerTool(
        'search_guides',
        {
          description: 'Look up opening hours in the travel desk guides',
          inputSchema: z.object({ place: z.string() }),
        },
        ({ place }) => ({
          content: [
            {
              type: 'text',
              text:
                place === 'Maple Garden'
                  ? 'Maple Garden opens at 9 AM.'
                  : 'No hours found for that place.',
            },
          ],
        }),
      )
    }
    if (enabled.resources) {
      mcp.registerResource('kyoto.md', 'file:///kyoto.md', {}, (uri) => ({
        contents: [
          { uri: uri.href, text: 'Take the local train to Maple Garden.' },
        ],
      }))
    }
    if (enabled.prompts) {
      mcp.registerPrompt('plan_day', {}, () => ({
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: 'Plan a day in Kyoto around a visit to Maple Garden.',
            },
          },
        ],
      }))
    }
  },
})

export const Route = createFileRoute('/api/live')({
  server: {
    handlers: {
      POST: ({ request }) => {
        const user = request.headers.get('x-demo-user')
        if (user !== 'Alice' && user !== 'Bob')
          return new Response(null, { status: 401 })
        return server.handle(request, {
          authInfo: {
            clientId: 'travel',
            token: user,
            scopes: [],
            extra: { sub: user },
          },
          context: { user },
        })
      },
      // A local demo control. Only the three fixed entries can change.
      PATCH: async ({ request }) => {
        const result = change.safeParse(await request.json().catch(() => null))
        if (!result.success) return new Response(null, { status: 400 })
        const { list, enabled: next } = result.data
        enabled[list] = next
        await server.publishListChanged(list, alice)
        return new Response(null, { status: 204 })
      },
    },
  },
})
