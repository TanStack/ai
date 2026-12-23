import { spawnSync } from 'node:child_process'
import { expect, test } from '@playwright/test'

test('Smol Machines runs a chat tool inside a local microVM', () => {
  test.skip(
    process.env.SMOLMACHINES_E2E !== '1',
    'Requires a local hypervisor and OCI image access',
  )
  test.setTimeout(180_000)
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `
        import assert from 'node:assert/strict'
        import { randomUUID } from 'node:crypto'
        import { mkdtemp, rm } from 'node:fs/promises'
        import { tmpdir } from 'node:os'
        import { join } from 'node:path'
        import { chat, toolDefinition } from './packages/ai/dist/esm/index.js'
        import { fakeText } from './packages/ai/dist/esm/testing.js'
        import { defineSandbox, defineWorkspace, SandboxCapability, withSandbox } from './packages/ai-sandbox/dist/esm/index.js'
        import { smolMachinesSandbox } from './packages/ai-sandbox-smolmachines/dist/esm/index.js'

        const provider = smolMachinesSandbox()
        const definition = defineSandbox({
          id: 'smol-e2e',
          provider,
          workspace: defineWorkspace({ source: { type: 'none' }, setup: ['echo ready > status'] }),
          fileEvents: false,
        })
        const threadId = randomUUID()
        const runId = randomUUID()
        let sandbox
        const tool = toolDefinition({
          name: 'readStatus',
          description: 'Read the workspace setup status',
          inputSchema: { type: 'object', properties: {} },
        }).server(async (_, context) => {
          sandbox = context.get(SandboxCapability)
          const result = await sandbox.process.exec('cat status && uname -s')
          return result.stdout.trim()
        })
        const fake = fakeText()
        fake.setResponses([
          { toolCalls: [{ name: 'readStatus', input: {} }] },
          ({ request }) => ({ text: String(request.messages.find((message) => message.role === 'tool')?.content) }),
        ])
        try {
          const { text } = await chat({
            adapter: fake,
            threadId,
            runId,
            messages: [{ role: 'user', content: 'Read status' }],
            tools: [tool],
            middleware: [withSandbox(definition)],
            stream: false,
          })
          assert.match(text, /ready.*Linux/s)
          assert.equal(await sandbox.fs.read('status'), 'ready\\n')
          const bytes = new Uint8Array([0, 255, 10])
          await sandbox.fs.write('data/bytes', bytes)
          assert.deepEqual([...await sandbox.fs.readBytes('data/bytes')], [...bytes])
          assert.equal((await sandbox.fs.list('data'))[0].name, 'bytes')
          const process = await sandbox.process.spawn('printf streamed')
          let out = ''
          for await (const chunk of process.stdout) out += chunk
          assert.equal(out, 'streamed')
          assert.equal(await process.wait(), 0)
          const pending = await sandbox.process.spawn('echo ready; (sleep 1 && touch leaked) & wait')
          for await (const chunk of pending.stdout) {
            if (chunk.includes('ready')) break
          }
          await pending.kill()
          await sandbox.process.exec('sleep 1.1')
          assert.equal(await sandbox.fs.exists('leaked'), false)
          const branch = await sandbox.fork()
          try {
            await branch.fs.write('status', 'child')
            assert.equal(await sandbox.fs.read('status'), 'ready\\n')
          } finally {
            await branch.destroy()
          }
          assert.equal((await provider.resume({ id: sandbox.id })).id, sandbox.id)
          const networked = smolMachinesSandbox({ resources: { allowHosts: ['example.com'] } })
          const networkContext = { threadId: randomUUID(), runId: randomUUID() }
          const allowed = defineSandbox({ id: 'egress-change', provider: networked })
          const denied = defineSandbox({
            id: allowed.id,
            provider: networked,
            policy: { capabilities: { network: 'deny' } },
          })
          try {
            await allowed.ensure(networkContext)
            await assert.rejects(denied.ensure(networkContext), /provider settings changed/)
          } finally {
            await allowed.destroy(networkContext)
          }
          const offline = await networked.create({ policy: { capabilities: { network: 'deny' } } })
          try {
            const resumed = await networked.resume({ id: offline.id })
            assert.equal(resumed.capabilities.ports, false)
            await assert.rejects(resumed.ports.connect(3000), { name: 'UnsupportedCapabilityError' })
            const fork = await resumed.fork()
            try {
              assert.equal(fork.capabilities.ports, false)
            } finally {
              await fork.destroy()
            }
          } finally {
            await offline.destroy()
          }
          const preview = await networked.create({})
          try {
            const server = await preview.process.spawn(
              'exec node -e "require(\\'http\\').createServer((req, res) => res.end(\\'guest\\')).listen(3000, \\'0.0.0.0\\', () => console.log(\\'ready\\'))"'
            )
            try {
              for await (const chunk of server.stdout) {
                if (chunk.includes('ready')) break
              }
              const resumed = await networked.resume({ id: preview.id })
              assert.equal(resumed.capabilities.ports, true)
              const { url } = await resumed.ports.connect(3000)
              assert.equal(await (await fetch(url, { signal: AbortSignal.timeout(5000) })).text(), 'guest')
            } finally {
              await server.kill()
            }
          } finally {
            await preview.destroy()
          }

          const checkpointDir = await mkdtemp(join(tmpdir(), 'smol-e2e-'))
          const checkpointProvider = smolMachinesSandbox({ checkpointDir })
          try {
            const source = await checkpointProvider.create({})
            try {
              await source.fs.write('status', 'checkpointed')
              const snapshot = await source.snapshot()
              const restored = await checkpointProvider.restoreSnapshot({ snapshotId: snapshot.id })
              try {
                assert.equal(await restored.fs.read('status'), 'checkpointed')
              } finally {
                await restored.destroy()
              }
              await checkpointProvider.deleteSnapshot({ snapshotId: snapshot.id })
            } finally {
              await source.destroy()
            }
          } finally {
            await rm(checkpointDir, { recursive: true, force: true })
          }
        } finally {
          await definition.destroy({ threadId, runId })
        }
      `,
    ],
    {
      cwd: new URL('../../../', import.meta.url),
      encoding: 'utf8',
      timeout: 165_000,
    },
  )
  expect(result.error).toBeUndefined()
  expect(result.status, result.stderr).toBe(0)
})
