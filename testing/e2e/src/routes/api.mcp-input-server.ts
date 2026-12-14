import { createFileRoute } from '@tanstack/react-router'
import { toolDefinition } from '@tanstack/ai'
import { createMCPServer } from '@tanstack/ai-mcp/server'
import type { MCPToolContext } from '@tanstack/ai-mcp/server'
import { z } from 'zod'

/**
 * A spec 2026 MCP server built with `createMCPServer`.
 *
 * `ask_city` calls `ctx.context.requestInput`. The first call ends as
 * `input_required`, so `chat()` pauses with an `mcp_input` interrupt.
 * After the user answers, the call returns the forecast for that city.
 *
 * `echo_trimmed` and `strict_title` carry a transform and a default, which the
 * JSON Schema the SDK validates against cannot express. They serve
 * `mcp-input-schema.spec.ts`, which proves the server parses a `tools/call`
 * input with the tool's own schema before the tool runs.
 */
const askCity = toolDefinition({
  name: 'ask_city',
  description: 'Ask the user for a city, then return its forecast',
  inputSchema: z.object({}),
}).server<MCPToolContext>(async (_args, ctx) => {
  const city = await ctx.context.requestInput({ message: 'Which city?' })
  return `Forecast for ${String(city)}: sunny`
})

const echoTrimmed = toolDefinition({
  name: 'echo_trimmed',
  description: 'Return the title trimmed, with its default flag filled in',
  inputSchema: z.object({
    title: z.string().trim().describe('Returned without surrounding spaces'),
    flag: z.boolean().default(false).describe('Filled in when absent'),
  }),
}).server(async (args) => `${args.title}|${args.flag}`)

const strictTitle = toolDefinition({
  name: 'strict_title',
  description: 'Return the title, refusing one that is blank after trimming',
  inputSchema: z.object({ title: z.string().trim().min(1) }),
}).server(async (args) => `title:${args.title}`)

const server = createMCPServer({
  name: 'weather-input',
  version: '1.0.0',
  tools: [askCity, echoTrimmed, strictTitle],
})

export const Route = createFileRoute('/api/mcp-input-server')({
  server: {
    handlers: {
      GET: ({ request }) => server.fetch(request),
      POST: ({ request }) => server.fetch(request),
      DELETE: ({ request }) => server.fetch(request),
    },
  },
})
