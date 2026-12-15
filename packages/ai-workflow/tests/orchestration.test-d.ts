import { expectTypeOf } from 'vitest'
import { defineAgent } from '@tanstack/ai'
import { createWorkflow } from '@tanstack/workflow-core'
import { z } from 'zod'
import { agentStep } from '../src'

const writer = defineAgent({
  name: 'writer',
  description: 'Drafts an article',
  inputSchema: z.object({ topic: z.string() }),
  outputSchema: z.object({ article: z.string() }),
  run: async ({ input }) => ({ article: input.topic }),
})

createWorkflow({ id: 'typed' }).handler(async (ctx) => {
  const result = await agentStep(ctx, 'draft', writer, { topic: 'Workflow' })
  expectTypeOf(result).toEqualTypeOf<{ article: string }>()

  // @ts-expect-error the agent input schema requires topic
  await agentStep(ctx, 'invalid', writer, { subject: 'Workflow' })

  return result
})

const buffered = defineAgent({
  name: 'buffered',
  description: 'Returns a buffered chat result',
  run: async () => ({ text: 'draft', chunks: [] }),
})

createWorkflow({ id: 'buffered' }).handler(async (ctx) => {
  const text = await agentStep(ctx, 'draft', buffered, undefined)
  expectTypeOf(text).toEqualTypeOf<string>()
  return text
})
