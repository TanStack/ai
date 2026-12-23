import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  createSecrets,
  defineSandbox,
  defineWorkspace,
  gitSkill,
  gitSource,
} from '@tanstack/ai-sandbox'
import { localProcessSandbox } from '@tanstack/ai-sandbox-local-process'
import { expect, test } from '@playwright/test'
import { TEXT } from '../src/routes/api.sandbox-local-process-exec'

/**
 * `exec()` of the local-process sandbox decodes UTF-8 across output chunks.
 * The route runs a command that writes one byte at a time, so each
 * multi-byte character is split between `data` chunks.
 */
test.describe('local-process sandbox exec() output', () => {
  let root = ''

  test.beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'e2e-local-process-exec-'))
  })

  test.afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  test('keeps multi-byte characters split across chunks', async ({
    request,
  }) => {
    const response = await request.post('/api/sandbox-local-process-exec', {
      data: { root },
    })
    const body = await response.text()
    expect(response.ok(), body).toBe(true)

    const result = JSON.parse(body)
    expect(result).toEqual({ stdout: TEXT, stderr: TEXT, exitCode: 0 })
  })

  test('rejects a root outside the temp folder', async ({ request }) => {
    const response = await request.post('/api/sandbox-local-process-exec', {
      data: { root: '/' },
    })
    expect(response.status()).toBe(400)
  })
})

test('a failed workspace clone stops sandbox initialization before setup', async () => {
  const root = await mkdtemp(join(tmpdir(), 'e2e-sandbox-clone-failure-'))
  const sandbox = defineSandbox({
    id: 'clone-failure',
    provider: localProcessSandbox({ dir: root }),
    workspace: defineWorkspace({
      source: gitSource({ url: pathToFileURL(join(root, 'missing.git')).href }),
      setup: ['touch setup-marker'],
    }),
  })

  try {
    await expect(
      sandbox.ensure({ threadId: 'clone-failure', runId: 'clone-failure' }),
    ).rejects.toThrow(/git clone failed with exit code [1-9]\d*/)
    expect((await stat(root)).isDirectory()).toBe(true)
    await expect(stat(join(root, 'setup-marker'))).rejects.toMatchObject({
      code: 'ENOENT',
    })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('sandbox initialization reuses an existing authenticated Git skill', async () => {
  const root = await mkdtemp(join(tmpdir(), 'e2e-sandbox-existing-skill-'))
  const skillDir = join(root, 'skills', 'existing')
  const secrets = createSecrets({ GIT_TOKEN: 'unused-test-token' })
  const sandbox = defineSandbox({
    id: 'existing-skill',
    provider: localProcessSandbox({ dir: root }),
    workspace: defineWorkspace({
      source: { type: 'none' },
      secrets,
      skills: [
        gitSkill({
          repo: 'http://127.0.0.1:1/existing.git',
          into: skillDir,
          secret: secrets.GIT_TOKEN,
        }),
      ],
      instructions: 'Use the existing skill.',
    }),
  })

  try {
    execFileSync('git', ['init', '--quiet', skillDir])
    await sandbox.ensure({
      threadId: 'existing-skill',
      runId: 'existing-skill',
    })
    expect(await readFile(join(root, 'AGENTS.md'), 'utf8')).toContain(
      'Use the existing skill.',
    )
    expect((await stat(join(skillDir, '.git'))).isDirectory()).toBe(true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
