import { chmod, mkdir, mkdtemp, rm, stat } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFileSnippetStorage } from '../src/storage/file-storage'
import { createAlwaysTrustedStrategy } from '../src/trust-strategies'
import type { SnippetStorage } from '../src/types'

function makeSnippetInput(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 'id-1',
    name: 'fetch_data',
    description: 'Fetches data',
    code: 'return input;',
    inputSchema: { type: 'object', properties: {} },
    outputSchema: { type: 'object', properties: {} },
    usageHints: ['Use for fetching'],
    dependsOn: [],
    trustLevel: 'untrusted' as const,
    stats: { executions: 0, successRate: 0 },
    ...overrides,
  } as Parameters<SnippetStorage['save']>[0]
}

describe('createFileSnippetStorage', () => {
  let dir: string
  let storage: SnippetStorage

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'snippets-test-'))
    storage = createFileSnippetStorage(dir)
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  it('returns empty index for a fresh directory', async () => {
    expect(await storage.loadIndex()).toEqual([])
  })

  it('creates the directory if it does not exist yet', async () => {
    const nested = join(dir, 'nested', 'deep')
    const deepStorage = createFileSnippetStorage(nested)
    await expect(deepStorage.loadIndex()).resolves.toEqual([])
  })

  it('saves a snippet and round-trips it via get', async () => {
    const saved = await storage.save(makeSnippetInput({ name: 'alpha' }))
    expect(saved.createdAt).toBeTruthy()
    expect(saved.updatedAt).toBeTruthy()

    const fetched = await storage.get('alpha')
    expect(fetched).not.toBeNull()
    expect(fetched!.code).toBe('return input;')
  })

  it('persists snippets across independent storage instances pointing at the same dir', async () => {
    await storage.save(makeSnippetInput({ name: 'persistent' }))

    const second = createFileSnippetStorage(dir)
    const reloaded = await second.get('persistent')
    expect(reloaded).not.toBeNull()
    expect(reloaded!.name).toBe('persistent')
  })

  it('separates code from metadata on disk', async () => {
    await storage.save(makeSnippetInput({ name: 'x', code: 'return 42;' }))
    const { readFile } = await import('node:fs/promises')
    const meta = JSON.parse(
      await readFile(join(dir, 'x', 'meta.json'), 'utf-8'),
    )
    const code = await readFile(join(dir, 'x', 'code.ts'), 'utf-8')
    expect(meta).not.toHaveProperty('code')
    expect(code).toBe('return 42;')
  })

  it('preserves createdAt when updating an existing snippet', async () => {
    // Deterministic clock: real timer sleeps are flaky because
    // Date.prototype.toISOString() has millisecond resolution and on fast
    // machines two saves can land in the same millisecond.
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
      const first = await storage.save(makeSnippetInput({ name: 'x' }))
      vi.setSystemTime(new Date('2026-01-01T00:00:01.000Z'))
      const second = await storage.save(
        makeSnippetInput({ name: 'x', description: 'updated' }),
      )
      expect(second.createdAt).toBe(first.createdAt)
      expect(second.updatedAt).not.toBe(first.updatedAt)
      expect(second.description).toBe('updated')
    } finally {
      vi.useRealTimers()
    }
  })

  it('deletes a snippet including its directory and index entry', async () => {
    await storage.save(makeSnippetInput({ name: 'doomed' }))
    expect(await storage.delete('doomed')).toBe(true)
    expect(await storage.get('doomed')).toBeNull()
    expect(await storage.loadIndex()).toEqual([])
  })

  it('returns false when deleting a missing snippet', async () => {
    expect(await storage.delete('missing')).toBe(false)
  })

  it('searches via matching and respects limit', async () => {
    await storage.save(makeSnippetInput({ id: '1', name: 'github_stats' }))
    await storage.save(makeSnippetInput({ id: '2', name: 'npm_search' }))
    await storage.save(makeSnippetInput({ id: '3', name: 'other_github_tool' }))

    const results = await storage.search('github', { limit: 2 })
    expect(results).toHaveLength(2)
    for (const r of results) {
      expect(r.name).toContain('github')
    }
  })

  it('updateStats increments and applies the trust strategy', async () => {
    const alwaysTrusted = createFileSnippetStorage({
      directory: dir,
      trustStrategy: createAlwaysTrustedStrategy(),
    })
    await alwaysTrusted.save(
      makeSnippetInput({ name: 'x', trustLevel: 'untrusted' }),
    )
    await alwaysTrusted.updateStats('x', true)
    const after = await alwaysTrusted.get('x')
    expect(after!.stats.executions).toBe(1)
    expect(after!.trustLevel).toBe('trusted')
  })

  it('updateStats is a no-op when snippet does not exist', async () => {
    await expect(storage.updateStats('missing', true)).resolves.toBeUndefined()
  })

  it('exposes the configured trust strategy', () => {
    const strategy = createAlwaysTrustedStrategy()
    const s = createFileSnippetStorage({
      directory: dir,
      trustStrategy: strategy,
    })
    expect(s.trustStrategy).toBe(strategy)
  })

  describe('rejects path traversal in snippet names', () => {
    const unsafeNames = [
      '..',
      '../escape',
      'a/b',
      'foo/../bar',
      '/abs',
      'win\\seg',
    ]

    it('save() throws and writes nothing outside the directory', async () => {
      for (const name of unsafeNames) {
        await expect(storage.save(makeSnippetInput({ name }))).rejects.toThrow(
          /Invalid snippet name/,
        )
      }
      // The `../escape` attempt must not have created a sibling of `dir`.
      expect(existsSync(join(dir, '..', 'escape'))).toBe(false)
    })

    it('delete() throws for unsafe names', async () => {
      await expect(storage.delete('../escape')).rejects.toThrow(
        /Invalid snippet name/,
      )
    })

    it('get() returns null for unsafe names', async () => {
      expect(await storage.get('../escape')).toBeNull()
    })

    it('still accepts ordinary identifier names', async () => {
      const saved = await storage.save(
        makeSnippetInput({ name: 'fetch_github-stats2' }),
      )
      expect(saved.name).toBe('fetch_github-stats2')
      expect(await storage.get('fetch_github-stats2')).not.toBeNull()
    })
  })

  describe('handles concurrent writes safely', () => {
    it('preserves all index entries across concurrent save() calls', async () => {
      const names = Array.from({ length: 8 }, (_, i) => `snippet_${i}`)
      await Promise.all(
        names.map((name) =>
          storage.save(makeSnippetInput({ id: `id-${name}`, name })),
        ),
      )

      const index = await storage.loadIndex()
      expect(index.map((entry) => entry.name).sort()).toEqual(names.sort())

      const all = await storage.loadAll()
      expect(all.map((s) => s.name).sort()).toEqual(names.sort())
    })

    it('preserves all execution counts across concurrent updateStats() calls', async () => {
      await storage.save(makeSnippetInput({ name: 'alpha' }))

      const outcomes = [true, true, false, true, false, true]
      await Promise.all(outcomes.map((ok) => storage.updateStats('alpha', ok)))

      const updated = await storage.get('alpha')
      expect(updated).not.toBeNull()
      expect(updated!.stats.executions).toBe(6)
      expect(updated!.stats.successRate).toBeCloseTo(4 / 6)
    })

    it('serializes concurrent save(), delete(), and updateStats() calls', async () => {
      await storage.save(
        makeSnippetInput({ id: 'id-existing', name: 'existing' }),
      )
      await storage.save(makeSnippetInput({ id: 'id-doomed', name: 'doomed' }))

      await Promise.all([
        storage.delete('doomed'),
        storage.updateStats('doomed', true),
        storage.save(makeSnippetInput({ id: 'id-added-1', name: 'added_1' })),
        storage.save(makeSnippetInput({ id: 'id-added-2', name: 'added_2' })),
        storage.updateStats('existing', true),
      ])

      expect(await storage.get('doomed')).toBeNull()
      const index = await storage.loadIndex()
      expect(index.map((entry) => entry.name).sort()).toEqual([
        'added_1',
        'added_2',
        'existing',
      ])
      const existing = await storage.get('existing')
      expect(existing!.stats.executions).toBe(1)
    })

    it('recovers the write queue after a rejected write', async () => {
      const results = await Promise.allSettled([
        storage.save(makeSnippetInput({ name: '../escape' })),
        storage.save(makeSnippetInput({ id: 'id-a', name: 'after_invalid' })),
        storage.delete('../escape'),
        storage.save(
          makeSnippetInput({ id: 'id-b', name: 'after_invalid_delete' }),
        ),
      ])

      expect(results[0]!.status).toBe('rejected')
      if (results[0]!.status === 'rejected') {
        expect(results[0]!.reason).toMatchObject({
          message: expect.stringMatching(/Invalid snippet name/),
        })
      }
      expect(results[1]!.status).toBe('fulfilled')
      expect(results[2]!.status).toBe('rejected')
      if (results[2]!.status === 'rejected') {
        expect(results[2]!.reason).toMatchObject({
          message: expect.stringMatching(/Invalid snippet name/),
        })
      }
      expect(results[3]!.status).toBe('fulfilled')

      const index = await storage.loadIndex()
      expect(index.map((entry) => entry.name).sort()).toEqual([
        'after_invalid',
        'after_invalid_delete',
      ])
    })

    it('recovers the write queue after an error inside updateStats()', async () => {
      let calls = 0
      const flakyStorage = createFileSnippetStorage({
        directory: dir,
        trustStrategy: {
          getInitialTrustLevel: () => 'untrusted',
          calculateTrustLevel: () => {
            calls += 1
            if (calls === 1) {
              throw new Error('strategy failure')
            }
            return 'trusted'
          },
        },
      })

      await flakyStorage.save(makeSnippetInput({ name: 'flaky_target' }))

      const results = await Promise.allSettled([
        flakyStorage.updateStats('flaky_target', true),
        flakyStorage.updateStats('flaky_target', true),
      ])

      expect(results[0]!.status).toBe('rejected')
      expect(results[1]!.status).toBe('fulfilled')

      const after = await flakyStorage.get('flaky_target')
      expect(after!.stats.executions).toBe(1)
      expect(after!.trustLevel).toBe('trusted')
    })

    it('does not expose truncated JSON to concurrent readers during writes', async () => {
      await storage.save(makeSnippetInput({ id: 'id-shared', name: 'shared' }))
      for (let i = 0; i < 4; i++) {
        await storage.save(
          makeSnippetInput({
            id: `id-seed-${i}`,
            name: `seed_${i}`,
            description: 'x'.repeat(200),
          }),
        )
      }

      let writing = true
      const writes = Promise.all(
        Array.from({ length: 12 }, (_, i) =>
          i % 2 === 0
            ? storage.save(
                makeSnippetInput({
                  id: `id-w-${i}`,
                  name: `writer_${i}`,
                  description: 'y'.repeat(200),
                }),
              )
            : storage.updateStats('shared', true),
        ),
      ).finally(() => {
        writing = false
      })

      const reads = (async () => {
        while (writing) {
          const [index, shared] = await Promise.all([
            storage.loadIndex(),
            storage.get('shared'),
          ])
          expect(Array.isArray(index)).toBe(true)
          expect(shared).not.toBeNull()
          expect(shared!.code).toBe('return input;')
        }
      })()

      await Promise.all([writes, reads])

      const finalShared = await storage.get('shared')
      expect(finalShared!.stats.executions).toBe(6)
    })

    it('never returns mismatched metadata and code to concurrent readers', async () => {
      await storage.save(
        makeSnippetInput({ id: 'v1', name: 'versioned', code: 'v1' }),
      )

      let writing = true
      const writes = Promise.all(
        Array.from({ length: 6 }, (_, i) => {
          const tag = `v${i + 2}`
          return storage.save(
            makeSnippetInput({
              id: tag,
              name: 'versioned',
              code: tag.repeat(20_000),
            }),
          )
        }),
      ).finally(() => {
        writing = false
      })

      const reads = (async () => {
        while (writing) {
          const snap = await storage.get('versioned')
          expect(snap).not.toBeNull()
          expect(snap!.code.startsWith(snap!.id)).toBe(true)
        }
      })()

      await Promise.all([writes, reads])
    })

    it('does not let a failed write overwrite a subsequent retry', async () => {
      await mkdir(join(dir, 'blocked_retry', 'code.ts'), { recursive: true })
      await expect(
        storage.save(
          makeSnippetInput({
            id: 'old',
            name: 'blocked_retry',
            code: 'old',
          }),
        ),
      ).rejects.toThrow()

      await rm(join(dir, 'blocked_retry', 'code.ts'), { recursive: true })
      const saved = await storage.save(
        makeSnippetInput({ id: 'new', name: 'blocked_retry', code: 'new' }),
      )
      expect(saved.id).toBe('new')

      const loaded = await storage.get('blocked_retry')
      expect(loaded?.id).toBe('new')
      expect(loaded?.code).toBe('new')
      const index = await storage.loadIndex()
      expect(index.find((e) => e.name === 'blocked_retry')?.id).toBe('new')
    })

    it.skipIf(process.platform === 'win32')(
      'preserves existing file permissions on update',
      async () => {
        await storage.save(
          makeSnippetInput({ id: 'p1', name: 'perm_test', code: 'v1' }),
        )
        const files = [
          join(dir, '_index.json'),
          join(dir, 'perm_test', 'meta.json'),
          join(dir, 'perm_test', 'code.ts'),
        ]
        for (const f of files) {
          await chmod(f, 0o600)
        }

        await storage.save(
          makeSnippetInput({ id: 'p2', name: 'perm_test', code: 'v2' }),
        )
        for (const f of files) {
          expect((await stat(f)).mode & 0o777).toBe(0o600)
        }
      },
    )
  })
})
