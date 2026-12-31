import { expect, test } from '@playwright/test'
import { chat, toolDefinition } from '@tanstack/ai'
import { createCodeMode } from '@tanstack/ai-code-mode'
import { createQuickJSIsolateDriver } from '@tanstack/ai-isolate-quickjs'
import { fakeText } from '@tanstack/ai/testing'
import { z } from 'zod'

const address = z.object({ zip: z.string() }).meta({ id: 'Order.Address' })
const label = z.object({ 'size"': z.number() }).meta({ id: 'Order_Address' })

const createOrder = toolDefinition({
  name: 'createOrder',
  description: 'Create an order',
  inputSchema: z.object({ address, label }),
}).server(() => Promise.resolve({ ok: true }))

test('the model sees distinct types for Zod ids that normalize to the same name', async () => {
  const adapter = fakeText()
  adapter.setResponses([
    ({ request }) => ({ text: request.systemPrompts?.join('\n') ?? '' }),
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
  expect(text).toContain('"size\\"": number')
  expect(text).toContain('label: External_createOrderInput_Order_Address_2')
})
