import { spawnSync } from 'node:child_process'
import { expect, test } from '@playwright/test'

// The tool list goes from the host to the agent CLI. No provider request
// reaches this path, so this exercises the built package in a real process
// without aimock.
test('the agent gets the annotations of a tool, also from a co-located bridge', () => {
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `
        import {
          remoteToolStubs,
          startHostToolBridge,
          toolDescriptors,
        } from './packages/ai-sandbox/dist/esm/index.js'

        const searchDocs = {
          name: 'searchDocs',
          description: 'Search the docs.',
          metadata: { annotations: { readOnlyHint: true } },
          execute: () => 'found',
        }

        async function listedAnnotations(tools) {
          const bridge = await startHostToolBridge(tools, {
            hostForSandbox: '127.0.0.1',
            threadId: 'thread-1',
          })
          try {
            const response = await fetch(bridge.url, {
              method: 'POST',
              headers: {
                authorization: 'Bearer ' + bridge.token,
                'content-type': 'application/json',
                accept: 'application/json, text/event-stream',
              },
              body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
            })
            const body = await response.text()
            const message = JSON.parse(body.slice(body.indexOf('{')))
            return message.result.tools[0].annotations
          } finally {
            await bridge.close()
          }
        }

        // The co-located model sends the tools into the container as JSON.
        const wire = JSON.parse(JSON.stringify(toolDescriptors([searchDocs])))
        const stubs = remoteToolStubs(wire, { execute: async () => 'found' })

        console.log(JSON.stringify({
          host: await listedAnnotations([searchDocs]) ?? null,
          colocated: await listedAnnotations(stubs) ?? null,
        }))
      `,
    ],
    {
      cwd: new URL('../../../', import.meta.url),
      encoding: 'utf8',
      timeout: 10_000,
    },
  )

  expect(result.error).toBeUndefined()
  expect(result.status, result.stderr).toBe(0)
  expect(JSON.parse(result.stdout)).toEqual({
    host: { readOnlyHint: true },
    colocated: { readOnlyHint: true },
  })
})
