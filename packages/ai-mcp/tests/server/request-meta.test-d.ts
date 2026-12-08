import { toolDefinition } from '@tanstack/ai'
import { expectTypeOf } from 'vitest'
import { z } from 'zod'
import { createMCPClient } from '../../src/client'
import { createMCPServer } from '../../src/server/create-server'

// A tool reads the request `_meta` on the core context, with no generic.
const look = toolDefinition({
  name: 'look',
  description: 'Reads the request _meta',
  inputSchema: z.object({}),
}).server(async (_args, ctx) => {
  expectTypeOf(ctx?.meta).toEqualTypeOf<Record<string, unknown> | undefined>()
  return 'ok'
})

const server = createMCPServer({
  name: 'meta',
  version: '1.0.0',
  tools: [look],
})

// The in-process client takes `meta` on `callTool`.
const direct = await createMCPClient({ server })
await direct.callTool('look', {}, { meta: { 'acme.com/tenantId': 't1' } })
