import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { expect, test } from '@playwright/test'
import { chat, toolDefinition } from '@tanstack/ai'
import { fakeText } from '@tanstack/ai/testing'
import { createCodeModeTool } from '@tanstack/ai-code-mode'
import { createDaytonaIsolateDriver } from '@tanstack/ai-isolate-daytona'
import { createQuickJSIsolateDriver } from '@tanstack/ai-isolate-quickjs'
import { z } from 'zod'

const drivers = {
  QuickJS: createQuickJSIsolateDriver(),
  Daytona: createDaytonaIsolateDriver({
    sandbox: {
      process: {
        async codeRun(code) {
          // Run the fixed test program in a fresh process for each round.
          const { stdout } = await promisify(execFile)(
            process.execPath,
            ['-e', code],
            { timeout: 5000 },
          )
          return { result: stdout }
        },
      },
    },
  }),
  'Daytona v2': createDaytonaIsolateDriver({
    sandbox: {
      async runCode(code) {
        // A v2 kernel allows top-level await, so run the program as a module.
        const { stdout } = await promisify(execFile)(
          process.execPath,
          ['--input-type=module', '-e', code],
          { timeout: 5000 },
        )
        return { logs: { stdout } }
      },
    },
  }),
}

for (const [name, driver] of Object.entries(drivers)) {
  test(`${name} retries only after a real tool failure`, async () => {
    let calls = 0
    const reserve = toolDefinition({
      name: 'reserve',
      description: 'Reserve a seat',
      inputSchema: z.object({}),
    }).server(async () => {
      calls++
      if (calls === 1) throw new Error('Seat unavailable')
      return 'reserved'
    })

    const adapter = fakeText()
    adapter.setResponses([
      {
        toolCalls: [
          {
            name: 'execute_typescript',
            input: {
              typescriptCode: `
                for (let attempt = 0; attempt < 3; attempt++) {
                  try { return await external_reserve({}) } catch {}
                }
                return 'failed'
              `,
            },
          },
        ],
      },
      ({ request }) => ({ text: String(request.messages.at(-1)?.content) }),
    ])
    const { text } = await chat({
      adapter,
      threadId: `code-mode-replay-${name}`,
      messages: [{ role: 'user', content: 'Reserve a seat' }],
      tools: [createCodeModeTool({ driver, tools: [reserve] })],
      stream: false,
    })
    expect(text).toContain('reserved')
    expect(calls).toBe(2)
  })

  test(`${name} sends the input that each call had`, async () => {
    const sent: Array<number> = []
    const getPage = toolDefinition({
      name: 'getPage',
      description: 'Get one page of results',
      inputSchema: z.object({ page: z.number() }),
    }).server(async ({ page }) => {
      sent.push(page)
      return `page ${page}`
    })

    const adapter = fakeText()
    adapter.setResponses([
      {
        toolCalls: [
          {
            name: 'execute_typescript',
            input: {
              typescriptCode: `
                const query = { page: 1 }
                const pages = []
                for (let i = 0; i < 3; i++) {
                  pages.push(external_getPage(query))
                  query.page++
                }
                return Promise.all(pages)
              `,
            },
          },
        ],
      },
      ({ request }) => ({ text: String(request.messages.at(-1)?.content) }),
    ])
    await chat({
      adapter,
      threadId: `code-mode-replay-input-${name}`,
      messages: [{ role: 'user', content: 'Get three pages' }],
      tools: [createCodeModeTool({ driver, tools: [getPage] })],
      stream: false,
    })
    expect(sent).toEqual([1, 2, 3])
  })
}
