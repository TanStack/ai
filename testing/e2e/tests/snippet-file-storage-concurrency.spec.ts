import { spawnSync } from 'node:child_process'
import { expect, test } from '@playwright/test'

// File storage runs on the Node host without provider HTTP traffic.
// Exercise the built subpath export directly in a real Node process.
test('createFileSnippetStorage preserves index entries, stats, and consistent reads under concurrent operations', () => {
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      `
        import assert from 'node:assert/strict'
        import { mkdtemp, rm } from 'node:fs/promises'
        import { tmpdir } from 'node:os'
        import { join } from 'node:path'
        import { createFileSnippetStorage } from './packages/ai-code-mode-snippets/dist/esm/storage/index.js'

        const dir = await mkdtemp(join(tmpdir(), 'e2e-snippet-storage-'))
        try {
          const storage = createFileSnippetStorage(dir)
          const make = (name, id = 'id-' + name, code = 'return ' + JSON.stringify(id) + ';') => ({
            id,
            name,
            description: name,
            code,
            inputSchema: {},
            outputSchema: {},
            usageHints: [],
            dependsOn: [],
            trustLevel: 'untrusted',
            stats: { executions: 0, successRate: 0 },
          })

          await Promise.all(
            Array.from({ length: 8 }, (_, i) => storage.save(make('s_' + i))),
          )
          const index = await storage.loadIndex()
          assert.equal(index.length, 8)

          await Promise.all([
            ...Array.from({ length: 6 }, () => storage.updateStats('s_0', true)),
            storage.save(make('s_1', 'v2', 'return "v2";')),
            storage.get('s_1').then((snap) => {
              if (snap) assert.equal(snap.code, 'return ' + JSON.stringify(snap.id) + ';')
            }),
          ])

          const s0 = await storage.get('s_0')
          assert.equal(s0?.stats.executions, 6)
          const s1 = await storage.get('s_1')
          assert.equal(s1?.id, 'v2')
          assert.equal(s1?.code, 'return "v2";')
          console.log('concurrent file storage ok')
        } finally {
          await rm(dir, { recursive: true, force: true })
        }
      `,
    ],
    {
      cwd: new URL('../../../', import.meta.url),
      encoding: 'utf8',
      timeout: 15_000,
    },
  )

  expect(result.error).toBeUndefined()
  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout).toContain('concurrent file storage ok')
})
