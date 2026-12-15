/**
 * Daytona provider snapshot restore, resume, create options, and secret
 * handling. The SDK is mocked so these tests do not create billed sandboxes.
 * Issues #1081 item 7, #1083, #1084, #1085.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ConflictError } from '@daytona/sdk/v2'
import type { Sandbox } from '@daytona/sdk/v2'
import type { Mock } from 'vitest'

const { create, createFromSnapshot, get, del, secretSet } = vi.hoisted(() => {
  return {
    create: vi.fn(),
    createFromSnapshot: vi.fn(),
    get: vi.fn(),
    del: vi.fn(),
    secretSet: vi.fn(),
  }
})

vi.mock('@daytona/sdk', () => ({
  Daytona: class {
    get v2() {
      return {
        create,
        createFromSnapshot,
        get,
        delete: del,
        secrets: { set: secretSet },
      }
    }
  },
}))

import { daytonaSandbox } from '../src/index'

interface FakeRemote {
  sandbox: Sandbox
  run: Mock
  replaceSecrets: Mock
  updateNetworkPolicy: Mock
}

function fakeRemoteSandbox(
  id: string,
  extras: {
    state?: string
    start?: Mock
    run?: Mock
    fs?: Record<string, Mock>
    createSession?: Mock
  } = {},
): FakeRemote {
  const run = extras.run ?? vi.fn(async () => ({ output: '', exitCode: 0 }))
  const replaceSecrets = vi.fn(async () => ({ etag: 'etag-2' }))
  const updateNetworkPolicy = vi.fn(async () => ({ etag: 'net-2' }))
  const sandbox = {
    id,
    state: extras.state ?? 'started',
    start: extras.start ?? vi.fn(async () => {}),
    process: {
      run,
      ...(extras.createSession !== undefined
        ? { createSession: extras.createSession }
        : {}),
    },
    delete: vi.fn(async () => {}),
    getSecrets: vi.fn(async () => ({ etag: 'etag-1', secrets: [] })),
    replaceSecrets,
    getNetworkPolicy: vi.fn(async () => ({ etag: 'net-1' })),
    updateNetworkPolicy,
    ...(extras.fs !== undefined ? { fs: extras.fs } : {}),
  } as unknown as Sandbox
  return { sandbox, run, replaceSecrets, updateNetworkPolicy }
}

function envValues(call: ReadonlyArray<unknown>): Array<string> {
  const options = call[1]
  if (typeof options !== 'object' || options === null || !('env' in options)) {
    return []
  }
  const env = options.env
  if (typeof env !== 'object' || env === null) return []
  return Object.values(env).filter(
    (value): value is string => typeof value === 'string',
  )
}

beforeEach(() => {
  create.mockReset()
  createFromSnapshot.mockReset()
  get.mockReset()
  del.mockReset()
  secretSet.mockReset()
  secretSet.mockResolvedValue({ name: 'created' })
})

describe('daytonaSandbox snapshots', () => {
  it('advertises snapshots: true and implements restoreSnapshot', () => {
    const provider = daytonaSandbox({ apiKey: 'test-key' })
    expect(provider.capabilities().snapshots).toBe(true)
    expect(provider.restoreSnapshot).toBeTypeOf('function')
  })

  it('restores a snapshot by creating a sandbox from that snapshot name', async () => {
    const restored = fakeRemoteSandbox('sbx-restored')
    createFromSnapshot.mockResolvedValue(restored.sandbox)
    const provider = daytonaSandbox({ apiKey: 'test-key' })

    const handle = await provider.restoreSnapshot!({
      snapshotId: 'tanstack-ai-sandbox-snapshot-sbx-1-after-setup',
    })

    expect(createFromSnapshot).toHaveBeenCalledWith(
      'tanstack-ai-sandbox-snapshot-sbx-1-after-setup',
      expect.any(Object),
    )
    expect(create).not.toHaveBeenCalled()
    expect(handle.id).toBe('sbx-restored')
    expect(handle.provider).toBe('daytona')
  })

  it('mounts workspace secrets as organization Secrets on restore', async () => {
    const restored = fakeRemoteSandbox('sbx-restored')
    createFromSnapshot.mockResolvedValue(restored.sandbox)
    const provider = daytonaSandbox({ apiKey: 'test-key' })

    await provider.restoreSnapshot!({
      snapshotId: 'tanstack-ai-sandbox-snapshot-sbx-1-after-setup',
      env: { ANTHROPIC_API_KEY: 'sk-secret-value' },
    })

    const secretName = secretSet.mock.calls[0]?.[0]
    expect(secretName).toMatch(/^tanstack_ANTHROPIC_API_KEY_[0-9a-f]{12}$/)
    expect(createFromSnapshot.mock.calls[0]?.[0]).toBe(
      'tanstack-ai-sandbox-snapshot-sbx-1-after-setup',
    )
    const options = createFromSnapshot.mock.calls[0]?.[1]
    expect(options).not.toHaveProperty('secrets')
    expect(options).not.toHaveProperty('envVars')
    expect(restored.replaceSecrets).toHaveBeenCalledWith(
      [{ name: secretName, env: 'ANTHROPIC_API_KEY' }],
      { ifMatch: 'etag-1' },
    )
  })
})

// Issue #1083: Daytona stops an idle sandbox after 15 minutes. resume()
// used to wrap daytona.get() only. A stopped sandbox accepts get() but
// rejects process.run until it is started again.
describe('daytonaSandbox resume', () => {
  it('starts a stopped sandbox before returning the handle', async () => {
    const start = vi.fn(async () => {})
    get.mockResolvedValue(
      fakeRemoteSandbox('sbx-idle', { state: 'stopped', start }).sandbox,
    )
    const provider = daytonaSandbox({ apiKey: 'test-key' })

    const handle = await provider.resume({ id: 'sbx-idle' })

    expect(handle).not.toBeNull()
    expect(handle?.id).toBe('sbx-idle')
    expect(start).toHaveBeenCalledOnce()
  })

  it('starts a paused sandbox before returning the handle', async () => {
    const start = vi.fn(async () => {})
    get.mockResolvedValue(
      fakeRemoteSandbox('sbx-paused', { state: 'paused', start }).sandbox,
    )
    const provider = daytonaSandbox({ apiKey: 'test-key' })

    await provider.resume({ id: 'sbx-paused' })

    expect(start).toHaveBeenCalledOnce()
  })

  it('does not start a sandbox that is already started', async () => {
    const start = vi.fn(async () => {})
    get.mockResolvedValue(
      fakeRemoteSandbox('sbx-live', { state: 'started', start }).sandbox,
    )
    const provider = daytonaSandbox({ apiKey: 'test-key' })

    const handle = await provider.resume({ id: 'sbx-live' })

    expect(handle?.id).toBe('sbx-live')
    expect(start).not.toHaveBeenCalled()
  })

  it('returns null when the sandbox is gone', async () => {
    get.mockRejectedValue(new Error('not found'))
    const provider = daytonaSandbox({ apiKey: 'test-key' })

    await expect(provider.resume({ id: 'missing' })).resolves.toBeNull()
  })

  it('does not overlay secret plaintext after resume', async () => {
    const run = vi.fn(async () => ({ output: '', exitCode: 0 }))
    get.mockResolvedValue(fakeRemoteSandbox('sbx-live', { run }).sandbox)
    const provider = daytonaSandbox({ apiKey: 'test-key' })

    const handle = await provider.resume({ id: 'sbx-live' })
    expect(handle).not.toBeNull()
    await handle!.env.set({ ANTHROPIC_API_KEY: 'sk-secret-value' })
    await handle!.process.exec('echo hello')

    const overlay = run.mock.calls.filter((call) =>
      envValues(call).includes('sk-secret-value'),
    )
    expect(overlay).toEqual([])
  })
})

// Issue #1084: create-time env vars stay in the Daytona sandbox record.
// Workspace secrets are organization Secrets referenced by name.
// Issue #1085: create must forward name, idle policy, and network block.
describe('daytonaSandbox create', () => {
  it('does not put workspace secrets into create-time env vars', async () => {
    create.mockResolvedValue(fakeRemoteSandbox('sbx-1').sandbox)
    const provider = daytonaSandbox({ apiKey: 'test-key' })

    const handle = await provider.create({
      env: { ANTHROPIC_API_KEY: 'sk-secret-value' },
    })

    expect(create).toHaveBeenCalledWith(
      expect.not.objectContaining({
        env: expect.anything(),
      }),
    )
    const payload = create.mock.calls[0]?.[0]
    expect(payload).not.toHaveProperty('envVars')
    expect(handle.id).toBe('sbx-1')
  })

  it('mounts workspace secrets as Daytona organization Secrets', async () => {
    create.mockResolvedValue(fakeRemoteSandbox('sbx-1').sandbox)
    const provider = daytonaSandbox({ apiKey: 'test-key' })

    await provider.create({
      env: { ANTHROPIC_API_KEY: 'sk-secret-value' },
    })

    expect(secretSet).toHaveBeenCalledWith(
      expect.stringMatching(/^tanstack_ANTHROPIC_API_KEY_[0-9a-f]{12}$/),
      'sk-secret-value',
      {
        allowedDomains: ['*'],
        description: 'TanStack AI workspace secret',
      },
    )
    const secretName = secretSet.mock.calls[0]?.[0]
    const payload = create.mock.calls[0]?.[0]
    expect(payload).toEqual(
      expect.objectContaining({
        secrets: [{ name: secretName, env: 'ANTHROPIC_API_KEY' }],
      }),
    )
    expect(payload).not.toHaveProperty('envVars')
    expect(secretSet.mock.invocationCallOrder[0]).toBeLessThan(
      create.mock.invocationCallOrder[0] ?? Infinity,
    )
  })

  it('reuses an organization Secret when the name already exists', async () => {
    secretSet.mockRejectedValue(new ConflictError('exists'))
    create.mockResolvedValue(fakeRemoteSandbox('sbx-1').sandbox)
    const provider = daytonaSandbox({ apiKey: 'test-key' })

    await provider.create({
      env: { ANTHROPIC_API_KEY: 'sk-secret-value' },
    })

    const payload = create.mock.calls[0]?.[0] as {
      secrets?: Array<{ name: string; env: string }>
    }
    expect(payload.secrets?.[0]?.name).toMatch(
      /^tanstack_ANTHROPIC_API_KEY_[0-9a-f]{12}$/,
    )
    expect(payload.secrets?.[0]?.env).toBe('ANTHROPIC_API_KEY')
  })

  it('skips empty secret values', async () => {
    create.mockResolvedValue(fakeRemoteSandbox('sbx-1').sandbox)
    const provider = daytonaSandbox({ apiKey: 'test-key' })

    await provider.create({
      env: { ANTHROPIC_API_KEY: '' },
    })

    expect(secretSet).not.toHaveBeenCalled()
    const payload = create.mock.calls[0]?.[0]
    expect(payload).not.toHaveProperty('secrets')
  })

  it('does not overlay secret plaintext onto exec after create', async () => {
    const run = vi.fn(async (_command: string) => ({ output: '', exitCode: 0 }))
    create.mockResolvedValue(fakeRemoteSandbox('sbx-1', { run }).sandbox)
    const provider = daytonaSandbox({ apiKey: 'test-key' })

    const handle = await provider.create({
      env: { ANTHROPIC_API_KEY: 'sk-secret-value' },
    })
    await handle.env.set({ ANTHROPIC_API_KEY: 'sk-secret-value' })
    await handle.process.exec('echo hello')

    const secretCalls = run.mock.calls.filter((call) =>
      envValues(call).includes('sk-secret-value'),
    )
    expect(secretCalls).toEqual([])
    const commandCalls = run.mock.calls.filter(
      (call) => call[0] === 'echo hello',
    )
    expect(commandCalls.length).toBeGreaterThan(0)
    for (const call of commandCalls) {
      expect(String(call[0])).not.toContain('sk-secret-value')
    }
  })

  it('does not write secret plaintext into the spawn env file', async () => {
    const run = vi.fn(async (_command: string) => ({ output: '', exitCode: 0 }))
    const writeBytes = vi.fn(
      async (_path: string, _data: Uint8Array): Promise<void> => {},
    )
    const mkdir = vi.fn(async () => {})
    const start = vi.fn(async (_command: string) => ({
      streamLogs: async function* () {},
      wait: async () => ({ exitCode: 0 }),
      writeStdin: async () => {},
    }))
    const createSession = vi.fn(async () => ({
      start,
      delete: vi.fn(async () => {}),
    }))
    create.mockResolvedValue(
      fakeRemoteSandbox('sbx-1', {
        run,
        fs: { mkdir, writeBytes },
        createSession,
      }).sandbox,
    )
    const provider = daytonaSandbox({ apiKey: 'test-key' })

    const handle = await provider.create({
      env: { ANTHROPIC_API_KEY: 'sk-secret-value' },
    })
    await handle.env.set({ ANTHROPIC_API_KEY: 'sk-secret-value' })
    const proc = await handle.process.spawn('echo hi')
    await proc.wait()

    for (const call of writeBytes.mock.calls) {
      const data = call[1]
      const body =
        data instanceof Uint8Array ? Buffer.from(data).toString('utf8') : ''
      expect(body).not.toContain('sk-secret-value')
    }
    const command = start.mock.calls[0]?.[0]
    expect(command).not.toContain('sk-secret-value')
  })

  it('forwards the deterministic instance id as the Daytona name', async () => {
    create.mockResolvedValue(fakeRemoteSandbox('sbx-1').sandbox)
    const provider = daytonaSandbox({ apiKey: 'test-key' })

    await provider.create({ id: 'abc123def4567890' })

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'abc123def4567890' }),
    )
  })

  it('forwards autoStopInterval 0 as a disabled idle policy', async () => {
    create.mockResolvedValue(fakeRemoteSandbox('sbx-1').sandbox)
    const provider = daytonaSandbox({
      apiKey: 'test-key',
      autoStopInterval: 0,
    })

    await provider.create({})

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        lifecyclePolicy: { idleExpirySeconds: -1 },
      }),
    )
  })

  it('forwards ephemeral as delete-on-idle', async () => {
    create.mockResolvedValue(fakeRemoteSandbox('sbx-1').sandbox)
    const provider = daytonaSandbox({
      apiKey: 'test-key',
      ephemeral: true,
    })

    await provider.create({})

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        lifecyclePolicy: {
          idleExpirySeconds: 15 * 60,
          onIdleTimeout: 'delete',
        },
      }),
    )
  })

  it('blocks all network when the policy denies network', async () => {
    create.mockResolvedValue(fakeRemoteSandbox('sbx-1').sandbox)
    const provider = daytonaSandbox({ apiKey: 'test-key' })

    await provider.create({
      policy: { capabilities: { network: 'deny' } },
    })

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ networkPolicy: { blockAll: true } }),
    )
  })

  it('advertises networkPolicy: true', () => {
    const provider = daytonaSandbox({ apiKey: 'test-key' })
    expect(provider.capabilities().networkPolicy).toBe(true)
  })
})

describe('daytonaSandbox abort', () => {
  it.each(['create', 'restoreSnapshot'] as const)(
    '%s deletes a sandbox that comes after the abort',
    async (method) => {
      const abort = new AbortController()
      const late = fakeRemoteSandbox('sbx-late')
      const open = method === 'create' ? create : createFromSnapshot
      open.mockImplementation(async () => {
        abort.abort()
        return late.sandbox
      })
      del.mockResolvedValue(undefined)
      const provider = daytonaSandbox({ apiKey: 'test-key' })

      const made =
        method === 'create'
          ? provider.create({ signal: abort.signal })
          : provider.restoreSnapshot!({
              snapshotId: 'snap-1',
              signal: abort.signal,
            })

      await expect(made).rejects.toThrow()
      expect(del).toHaveBeenCalledWith(late.sandbox)
    },
  )

  it('deletes the sandbox when the abort comes while its workdir is made', async () => {
    const abort = new AbortController()
    const remote = fakeRemoteSandbox('sbx-setup', {
      run: vi.fn(async () => {
        abort.abort()
        return { output: '', exitCode: 0 }
      }),
    })
    create.mockResolvedValue(remote.sandbox)
    del.mockResolvedValue(undefined)
    const provider = daytonaSandbox({ apiKey: 'test-key' })

    await expect(provider.create({ signal: abort.signal })).rejects.toThrow()
    expect(del).toHaveBeenCalledWith(remote.sandbox)
  })
})
