import { expect, test } from '@playwright/test'
import { chat, toolDefinition } from '@tanstack/ai'
import { createCodeMode } from '@tanstack/ai-code-mode'
import { createQuickJSIsolateDriver } from '@tanstack/ai-isolate-quickjs'
import { fakeText } from '@tanstack/ai/testing'
import { z } from 'zod'

const address = z.object({ zip: z.string() }).meta({ id: 'Address' })

const createOrder = toolDefinition({
  name: 'createOrder',
  description: 'Create an order',
  inputSchema: z.object({ address }),
}).server(() => Promise.resolve({ ok: true }))

test('the model sees the fields of a Zod type with an id', async () => {
  const adapter = fakeText()
  adapter.setResponses([
    ({ request }) => ({ text: JSON.stringify(request.systemPrompts) }),
  ])
  const { tools, systemPrompt } = createCodeMode({
    driver: createQuickJSIsolateDriver(),
    tools: [createOrder],
  })

  const { text } = await chat({
    adapter,
    threadId: 'code-mode-referenced-types',
    messages: [{ role: 'user', content: 'Order a book' }],
    systemPrompts: [systemPrompt],
    tools,
    stream: false,
  })

  expect(text).toContain('zip: string')
})
