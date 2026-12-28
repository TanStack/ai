import { chat, toolDefinition } from '@tanstack/ai'
import { fakeText } from '@tanstack/ai/testing'
import { createCodeMode } from '@tanstack/ai-code-mode'
import { createPsychoScriptIsolateDriver } from '@tanstack/ai-isolate-psychoscript'
import { z } from 'zod'
import { test, expect } from './fixtures'

test('Code Mode runs typed programs with only the selected PsychoScript tools', async () => {
  const double = toolDefinition({
    name: 'double',
    description: 'Double a number',
    inputSchema: z.object({ n: z.number() }),
  }).server(async ({ n }) => n * 2)
  const { tools, systemPrompt } = createCodeMode({
    driver: createPsychoScriptIsolateDriver({ allowUnboundedMemory: true }),
    tools: [double],
  })
  const adapter = fakeText()
  adapter.setResponses([
    {
      toolCalls: [
        {
          name: 'execute_typescript',
          input: {
            typescriptCode: `
          const values: number[] = [2, 3]
          console.warn('running')
          return await Promise.all(values.map(n => external_double({ n })))
        `,
          },
        },
      ],
    },
    ({ request }) => ({
      text: String(request.messages.find((m) => m.role === 'tool')?.content),
    }),
  ])
  const { text } = await chat({
    adapter,
    threadId: 'psychoscript',
    tools,
    systemPrompts: [systemPrompt],
    messages: [{ role: 'user', content: 'Double two and three' }],
    stream: false,
  })
  expect(JSON.parse(text)).toMatchObject({
    success: true,
    result: [4, 6],
    logs: ['WARN: running'],
  })
})
