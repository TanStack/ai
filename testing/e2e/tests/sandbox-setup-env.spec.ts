import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { VALUE } from '../src/routes/api.sandbox-setup-env'

test.describe('sandbox workspace setup', () => {
  let root = ''

  test.beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'e2e-setup-env-'))
  })

  test.afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  test('passes exported variables to parallel steps', async ({ request }) => {
    const response = await request.post('/api/sandbox-setup-env', {
      data: { root },
    })
    const body = await response.text()
    expect(response.ok(), body).toBe(true)

    expect(JSON.parse(body)).toEqual({ first: VALUE, second: VALUE })
  })
})
