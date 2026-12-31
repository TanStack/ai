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
}).server(() => Promise.resolve({ name: 'Ada', tags: ['admin'] }))

test('the model can read an object that a program logs', async () => {
  const adapter = fakeText()
  adapter.setResponses([
    {
      toolCalls: [
        {
          name: 'execute_typescript',
          input: {
            typescriptCode:
              "console.log('user', await external_getUser({})); return 'done'",
          },
        },
      ],
    },
    ({ request }) => ({ text: String(request.messages.at(-1)?.content) }),
  ])

  const { text } = await chat({
    adapter,
    threadId: 'code-mode-console-objects',
    messages: [{ role: 'user', content: 'Log the user' }],
    tools: [
      createCodeModeTool({
        driver: createQuickJSIsolateDriver(),
        tools: [getUser],
      }),
    ],
    stream: false,
  })

  expect(JSON.parse(text).logs).toEqual([
    'user {"name":"Ada","tags":["admin"]}',
  ])
})
