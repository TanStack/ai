import { toolDefinition } from '@tanstack/ai'
import { expectTypeOf } from 'vitest'
import { z } from 'zod'
import { createMCPClient } from '../../src/client'
import { createMCPServer } from '../../src/server/create-server'
import { mcpToolResult } from '../../src/server/output'
import type { MCPToolContext } from '../../src/server/context'

const surfaceSchema = z.object({ surfaceId: z.string(), count: z.number() })

// A tool with an outputSchema can return a whole CallToolResult with no cast.
const compose = toolDefinition({
  name: 'compose',
  description: 'Returns content blocks and structuredContent',
  inputSchema: z.object({}),
  outputSchema: surfaceSchema,
}).server<MCPToolContext>(async (_args, ctx) => {
  expectTypeOf(ctx.context.meta).toEqualTypeOf<
    Record<string, unknown> | undefined
  >()
  return mcpToolResult({
    content: [
      { type: 'text', text: 'Showing revenue.' },
      {
        type: 'resource',
        resource: { uri: 'ui://surface/1', mimeType: 'text/plain', text: '' },
      },
    ],
    structuredContent: { surfaceId: 'revenue', count: 2 },
  })
})

// The output type still holds: a structuredContent of the wrong shape fails.
toolDefinition({
  name: 'wrong',
  description: 'Wrong structuredContent',
  inputSchema: z.object({}),
  outputSchema: surfaceSchema,
}).server(async () =>
  // @ts-expect-error count must be a number
  mcpToolResult({
    content: [],
    structuredContent: { surfaceId: 'x', count: 'two' },
  }),
)

// A plain output still works.
toolDefinition({
  name: 'plain',
  description: 'Plain output',
  inputSchema: z.object({}),
  outputSchema: surfaceSchema,
}).server(async () => ({ surfaceId: 'x', count: 1 }))

// The typed client keeps structuredContent typed from the outputSchema.
const server = createMCPServer({
  name: 'result',
  version: '1.0.0',
  tools: [compose],
})
const client = await createMCPClient<typeof server>({
  transport: { type: 'http', url: 'https://mcp.example.com/mcp' },
})
const result = await client.callTool('compose', {}, { meta: { a: 1 } })
expectTypeOf(result.structuredContent).toEqualTypeOf<
  { surfaceId: string; count: number } | undefined
>()

// A context that an app builds by hand, with no `meta` key, still fits.
const handBuilt: MCPToolContext = {
  authInfo: undefined,
  requestInput: async () => undefined,
  sample: async () => undefined,
}
expectTypeOf(handBuilt.meta).toEqualTypeOf<
  Record<string, unknown> | undefined
>()
