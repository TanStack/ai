import { expect, test } from '@playwright/test'
import { chat, toolDefinition } from '@tanstack/ai'
import { createCodeModeTool } from '@tanstack/ai-code-mode'
import { createQuickJSIsolateDriver } from '@tanstack/ai-isolate-quickjs'
import { fakeText } from '@tanstack/ai/testing'
import { z } from 'zod'

const getUser = toolDefinition({
  name: 'getUser',
  description: 'Get the user',
  inputSchema: z.object({}),
}).server(() => Promise.resolve({ name: 'Ada' }))

test('a program can call a tool that has no input without an argument', async () => {
  const adapter = fakeText()
  adapter.setResponses([
    {
      toolCalls: [
        {
          name: 'execute_typescript',
          input: { typescriptCode: 'return await external_getUser()' },
        },
      ],
    },
    ({ request }) => ({ text: String(request.messages.at(-1)?.content) }),
  ])

  const { text } = await chat({
    adapter,
    threadId: 'code-mode-missing-tool-input',
    messages: [{ role: 'user', content: 'Who am I?' }],
    tools: [
      createCodeModeTool({
        driver: createQuickJSIsolateDriver(),
        tools: [getUser],
      }),
    ],
    stream: false,
  })

  expect(text).toContain('"name":"Ada"')
})
