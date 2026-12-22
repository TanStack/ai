import { describe, expect, it, vi } from 'vitest'
import { journalReadStrategy } from '@tanstack/ai-sandbox'
import { DaytonaHandle } from '../src/handle'
import type { Sandbox } from '@daytona/sdk/v2'

function fakeSandbox(preview: {
  url: string
  token?: string
  signedUrl?: string
  signedToken?: string
}): Sandbox {
  return {
    id: 'sbx-1',
    ports: {
      previewLink: vi.fn(async () => ({
        url: preview.url,
        token: preview.token ?? '',
      })),
      signedPreviewLink: vi.fn(async () => ({
        url: preview.signedUrl ?? preview.url,
        token: preview.signedToken ?? preview.token ?? '',
        expiresAt: '2099-01-01T00:00:00Z',
      })),
    },
    delete: vi.fn(async () => {}),
  } as unknown as Sandbox
}

/**
 * A sandbox whose session command never reports an exit code, i.e. a process that
 * is still running — the only state in which "is it killable?" means anything.
 */
function fakeRunningSandbox(): {
  sandbox: Sandbox
  deleteSession: ReturnType<typeof vi.fn>
} {
  const deleteSession = vi.fn(async () => undefined)
  const sandbox = {
    id: 'sbx-1',
    process: {
      createSession: vi.fn(async () => ({
        delete: deleteSession,
        start: vi.fn(async () => ({
          streamLogs: async function* () {
            /* still running: no log frames */
          },
          wait: (options?: { signal?: AbortSignal }) =>
            new Promise<never>((_resolve, reject) => {
              const signal = options?.signal
              if (signal?.aborted) {
                reject(new Error('aborted'))
                return
              }
              signal?.addEventListener(
                'abort',
                () => reject(new Error('aborted')),
                { once: true },
              )
            }),
          writeStdin: vi.fn(async () => {}),
        })),
      })),
    },
    delete: vi.fn(async () => {}),
  } as unknown as Sandbox
  return { sandbox, deleteSession }
}

describe('DaytonaHandle capabilities', () => {
  it('does NOT advertise killableProcesses: kill() only aborts the client-side poll loop', () => {
    const sandbox = fakeSandbox({
      url: 'https://5173-sbx-1.proxy.daytona.work',
    })
    const handle = new DaytonaHandle({
      sandbox,
      workdir: '/home/daytona/workspace',
    })
    // Asserted as BEHAVIOR downstream, not just as a constant: the capability
    // selects the journal read strategy, and a wrong `true` would hand this
    // provider an unstoppable `tail -f` per run.
    expect(handle.capabilities.killableProcesses).toBe(false)
    expect(journalReadStrategy(handle)).toBe('poll')
  })

  it('kill() resolves BEFORE anything has tried to terminate the remote command', async () => {
    const { sandbox, deleteSession } = fakeRunningSandbox()
    const handle = new DaytonaHandle({
      sandbox,
      workdir: '/home/daytona/workspace',
    })

    const proc = await handle.process.spawn('sleep 987654321')
    await proc.kill()
    // This is the measurement that makes `killableProcesses: false` the honest
    // declaration. `kill()` has already resolved and the session — the only
    // mechanism that could terminate the command at all — has not been touched.
    expect(deleteSession).not.toHaveBeenCalled()

    // The delete does eventually happen, from the pump's `finally`, well after
    // `kill()` told the caller it was done.
    await proc.wait()
    expect(deleteSession).toHaveBeenCalled()
  }, 10_000)
})

describe('DaytonaHandle.ports.connect', () => {
  it('returns a signed preview URL for private sandboxes', async () => {
    const sandbox = fakeSandbox({
      url: 'https://5173-sbx-1.proxy.daytona.work',
      token: 'standard-tok',
      signedUrl: 'https://5173-signed-tok.proxy.daytona.work',
      signedToken: 'signed-tok',
    })
    const handle = new DaytonaHandle({
      sandbox,
      workdir: '/home/daytona/workspace',
    })

    const channel = await handle.ports.connect(5173)

    expect(sandbox.ports.previewLink).toHaveBeenCalledWith(5173)
    expect(sandbox.ports.signedPreviewLink).toHaveBeenCalledWith(5173, {
      expiresInSeconds: 3600,
    })
    expect(channel).toEqual({
      url: 'https://5173-signed-tok.proxy.daytona.work',
      token: 'signed-tok',
    })
    expect(channel.headers).toBeUndefined()
  })

  it('returns the plain preview URL for public sandboxes', async () => {
    const sandbox = fakeSandbox({
      url: 'https://5173-sbx-1.proxy.daytona.work',
    })
    const handle = new DaytonaHandle({
      sandbox,
      workdir: '/home/daytona/workspace',
    })

    const channel = await handle.ports.connect(5173)

    expect(sandbox.ports.signedPreviewLink).not.toHaveBeenCalled()
    expect(channel).toEqual({
      url: 'https://5173-sbx-1.proxy.daytona.work',
    })
  })
})

// Native Daytona git takes a path argument, not a shell string. A virtual
// clone target must still land under the real workdir.
// Issues #1081 item 4, #1085 item 4.
describe('DaytonaHandle.git.clone remaps /workspace', () => {
  it('clones a virtual /workspace dir into the real workdir', async () => {
    const clone = vi.fn(async () => {})
    const mkdir = vi.fn(async () => {})
    const sandbox = {
      id: 'sbx-1',
      git: { clone },
      fs: { mkdir, writeBytes: vi.fn(async () => {}) },
      process: {
        run: vi.fn(async () => ({ output: '', exitCode: 0 })),
      },
      delete: vi.fn(async () => {}),
    } as unknown as Sandbox
    const handle = new DaytonaHandle({
      sandbox,
      workdir: '/home/daytona/workspace',
    })

    await handle.git.clone({
      url: 'https://github.com/owner/skills-pack',
      dir: '/workspace/.tanstack-skills/skills-pack',
    })

    expect(mkdir).toHaveBeenCalledWith(
      '/home/daytona/workspace/.tanstack-skills',
      { mode: '755' },
    )
    expect(clone).toHaveBeenCalledWith('https://github.com/owner/skills-pack', {
      path: '/home/daytona/workspace/.tanstack-skills/skills-pack',
    })
    expect(sandbox.process.run).not.toHaveBeenCalled()
  })

  it('passes git auth as native username/password, not a command env export', async () => {
    const clone = vi.fn(async () => {})
    const sandbox = {
      id: 'sbx-1',
      git: { clone },
      process: {
        run: vi.fn(async () => ({ output: '', exitCode: 0 })),
      },
      delete: vi.fn(async () => {}),
    } as unknown as Sandbox
    const handle = new DaytonaHandle({
      sandbox,
      workdir: '/home/daytona/workspace',
    })

    await handle.git.clone({
      url: 'https://github.com/owner/private-repo',
      dir: '/workspace/app',
      auth: { username: 'x-access-token', token: 'ghs_secret' },
    })

    expect(clone).toHaveBeenCalledWith(
      'https://github.com/owner/private-repo',
      {
        path: '/home/daytona/workspace/app',
        username: 'x-access-token',
        password: 'ghs_secret',
      },
    )
    expect(sandbox.process.run).not.toHaveBeenCalled()
  })
})

// Issue #1084: secrets must not appear in the command string Daytona stores.
// Issue #1085 item 4: fs uses the native SDK, not base64-over-exec.
describe('DaytonaHandle env and native fs', () => {
  it('sends per-command env through process.run, not export prefixes', async () => {
    const run = vi.fn(async (_command: string) => ({ output: '', exitCode: 0 }))
    const sandbox = {
      id: 'sbx-1',
      process: { run },
      delete: vi.fn(async () => {}),
    } as unknown as Sandbox
    const handle = new DaytonaHandle({
      sandbox,
      workdir: '/home/daytona/workspace',
    })

    await handle.env.set({ ANTHROPIC_API_KEY: 'sk-secret-value' })
    await handle.process.exec('echo hello', {
      env: { GIT_ASKPASS_TOKEN: 'ghs_secret' },
    })

    expect(run).toHaveBeenCalledWith('echo hello', {
      cwd: '/home/daytona/workspace',
      env: {
        ANTHROPIC_API_KEY: 'sk-secret-value',
        GIT_ASKPASS_TOKEN: 'ghs_secret',
      },
    })
    const command = run.mock.calls[0]?.[0]
    expect(command).not.toContain('sk-secret-value')
    expect(command).not.toContain('ghs_secret')
    expect(command).not.toContain('export ')
  })

  it('applyEnvSet: false keeps env.set values out of process.run', async () => {
    const run = vi.fn(async () => ({ output: '', exitCode: 0 }))
    const sandbox = {
      id: 'sbx-1',
      process: { run },
      delete: vi.fn(async () => {}),
    } as unknown as Sandbox
    const handle = new DaytonaHandle({
      sandbox,
      workdir: '/home/daytona/workspace',
      applyEnvSet: false,
    })

    await handle.env.set({ ANTHROPIC_API_KEY: 'sk-secret-value' })
    await handle.process.exec('echo hello', {
      env: { GIT_ASKPASS_TOKEN: 'ghs_secret' },
    })

    expect(run).toHaveBeenCalledWith('echo hello', {
      cwd: '/home/daytona/workspace',
      env: { GIT_ASKPASS_TOKEN: 'ghs_secret' },
    })
  })

  it('writes files through native writeBytes, not a base64 exec command', async () => {
    const writeBytes = vi.fn(async () => {})
    const mkdir = vi.fn(async () => {})
    const run = vi.fn(async () => ({ output: '', exitCode: 0 }))
    const sandbox = {
      id: 'sbx-1',
      fs: { writeBytes, mkdir },
      process: { run },
      delete: vi.fn(async () => {}),
    } as unknown as Sandbox
    const handle = new DaytonaHandle({
      sandbox,
      workdir: '/home/daytona/workspace',
    })

    await handle.fs.write('/workspace/note.txt', 'inside the sandbox')

    expect(mkdir).toHaveBeenCalledWith('/home/daytona/workspace', {
      mode: '755',
    })
    expect(writeBytes).toHaveBeenCalledWith(
      '/home/daytona/workspace/note.txt',
      Buffer.from('inside the sandbox', 'utf8'),
    )
    expect(run).not.toHaveBeenCalled()
  })

  it('reads files through native readText', async () => {
    const readText = vi.fn(async () => 'inside the sandbox')
    const run = vi.fn(async () => ({ output: '', exitCode: 0 }))
    const sandbox = {
      id: 'sbx-1',
      fs: { readText },
      process: { run },
      delete: vi.fn(async () => {}),
    } as unknown as Sandbox
    const handle = new DaytonaHandle({
      sandbox,
      workdir: '/home/daytona/workspace',
    })

    await expect(handle.fs.read('/workspace/note.txt')).resolves.toBe(
      'inside the sandbox',
    )
    expect(readText).toHaveBeenCalledWith('/home/daytona/workspace/note.txt')
    expect(run).not.toHaveBeenCalled()
  })
})

function logFrame(data: string, channel: 'stdout' | 'stderr' = 'stdout') {
  return {
    type: 'log' as const,
    cursor: '1',
    frame: { cursor: '1', channel, data, timestampMs: 0 },
  }
}

function sessionSandbox(options?: {
  stdout?: string
  wait?: () => Promise<{ exitCode?: number }>
  start?: ReturnType<typeof vi.fn>
  writeStdin?: ReturnType<typeof vi.fn>
  fs?: Record<string, unknown>
}) {
  const writeStdin = options?.writeStdin ?? vi.fn(async () => {})
  const start =
    options?.start ??
    vi.fn(async () => ({
      streamLogs: async function* () {
        if (options?.stdout !== undefined) yield logFrame(options.stdout)
      },
      wait: options?.wait ?? (async () => ({ exitCode: 0 })),
      writeStdin,
    }))
  const sandbox = {
    id: 'sbx-1',
    ...(options?.fs !== undefined ? { fs: options.fs } : {}),
    process: {
      createSession: vi.fn(async () => ({
        start,
        delete: vi.fn(async () => {}),
      })),
    },
    delete: vi.fn(async () => {}),
  } as unknown as Sandbox
  return { sandbox, start, writeStdin }
}

// Issue #1085 items 1 and 2: spawn follows the log stream and exposes session stdin.
describe('DaytonaHandle spawn stream and stdin', () => {
  it('follows session logs from streamLogs', async () => {
    const { sandbox } = sessionSandbox({ stdout: 'streamed-line\n' })
    const handle = new DaytonaHandle({
      sandbox,
      workdir: '/home/daytona/workspace',
    })

    const proc = await handle.process.spawn('echo streamed-line')
    let out = ''
    for await (const chunk of proc.stdout) out += chunk
    expect(out).toContain('streamed-line')
    expect(await proc.wait()).toBe(0)
  })

  it('does not leave an unhandled rejection when the status poll fails and no one waits', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    const { sandbox } = sessionSandbox({
      wait: async () => {
        throw new Error('sandbox not found')
      },
    })
    const handle = new DaytonaHandle({
      sandbox,
      workdir: '/home/daytona/workspace',
    })

    const proc = await handle.process.spawn('Xvfb :0')
    await new Promise((resolve) => setTimeout(resolve, 1100))
    process.off('unhandledRejection', unhandled)
    expect(unhandled).not.toHaveBeenCalled()
    await expect(proc.wait()).rejects.toThrow('sandbox not found')
  })

  it('does not put env values into the session command string', async () => {
    const writeBytes = vi.fn(async (_path: string, _data: Buffer) => {})
    const mkdir = vi.fn(async () => {})
    const { sandbox, start } = sessionSandbox({
      fs: { mkdir, writeBytes },
    })
    const handle = new DaytonaHandle({
      sandbox,
      workdir: '/home/daytona/workspace',
    })

    await handle.env.set({ ANTHROPIC_API_KEY: 'sk-secret-value' })
    const proc = await handle.process.spawn('echo hi')
    await proc.wait()

    expect(writeBytes).toHaveBeenCalledWith(
      '/home/daytona/workspace/.tanstack-ai-env',
      expect.any(Buffer),
    )
    const uploaded = writeBytes.mock.calls[0]?.[1]
    expect(uploaded).toBeInstanceOf(Buffer)
    expect(uploaded?.toString('utf8')).toContain(
      "ANTHROPIC_API_KEY='sk-secret-value'",
    )
    const command = start.mock.calls[0]?.[0]
    expect(command).toEqual(expect.any(String))
    expect(command).toContain('.tanstack-ai-env')
    expect(command).not.toContain('sk-secret-value')
    expect(command).not.toContain('export ANTHROPIC_API_KEY')
  })

  it('does not advertise writableStdin, because stdin.end() cannot send EOF', () => {
    const handle = new DaytonaHandle({
      sandbox: fakeSandbox({ url: 'https://x' }),
      workdir: '/home/daytona/workspace',
    })
    expect(handle.capabilities.writableStdin).toBe(false)
  })

  it('forwards stdin writes to the session command', async () => {
    const writeStdin = vi.fn(async () => {})
    const { sandbox } = sessionSandbox({ writeStdin })
    const handle = new DaytonaHandle({
      sandbox,
      workdir: '/home/daytona/workspace',
    })

    const proc = await handle.process.spawn('cat')
    await proc.stdin.write('prompt-line\n')
    await proc.wait()

    expect(writeStdin).toHaveBeenCalledWith('prompt-line\n')
  })
})

// `createSnapshot` captures a running sandbox. Names are hyphen-only.
// Issue #1081 item 7.
function fakeSnapshotSandbox(id: string) {
  const createSnapshot = vi.fn(async (_name: string) => {})
  // Sandbox from @daytona/sdk is a large class. Tests only need these methods.
  const sandbox = {
    id,
    createSnapshot,
    delete: vi.fn(async () => {}),
  } as unknown as Sandbox
  return { sandbox, createSnapshot }
}

describe('DaytonaHandle snapshots', () => {
  it('advertises snapshots: true and creates a named snapshot', async () => {
    const { sandbox, createSnapshot } = fakeSnapshotSandbox('sbx-1')
    const handle = new DaytonaHandle({
      sandbox,
      workdir: '/home/daytona/workspace',
    })

    expect(handle.capabilities.snapshots).toBe(true)
    expect(handle.snapshot).toBeTypeOf('function')

    const ref = await handle.snapshot!('after-setup')
    expect(createSnapshot).toHaveBeenCalledWith(
      'tanstack-ai-sandbox-snapshot-sbx-1-after-setup',
    )
    expect(ref.id).toBe('tanstack-ai-sandbox-snapshot-sbx-1-after-setup')
    expect(ref.label).toBe('after-setup')
  })

  it('snapshots a running sandbox without stopping it', async () => {
    const { sandbox, createSnapshot } = fakeSnapshotSandbox('sbx-1')
    const handle = new DaytonaHandle({
      sandbox,
      workdir: '/home/daytona/workspace',
    })

    await handle.snapshot!('after-setup')

    expect(createSnapshot).toHaveBeenCalledOnce()
  })

  it('propagates a snapshot error', async () => {
    const { sandbox, createSnapshot } = fakeSnapshotSandbox('sbx-1')
    createSnapshot.mockRejectedValueOnce(new Error('snapshot failed'))
    const handle = new DaytonaHandle({
      sandbox,
      workdir: '/home/daytona/workspace',
    })

    await expect(handle.snapshot!('after-setup')).rejects.toThrow(
      'snapshot failed',
    )
  })

  it('names an unlabeled snapshot from the sandbox id', async () => {
    const { sandbox, createSnapshot } = fakeSnapshotSandbox('sbx-abc123def456')
    const handle = new DaytonaHandle({
      sandbox,
      workdir: '/home/daytona/workspace',
    })

    const ref = await handle.snapshot!()
    expect(createSnapshot).toHaveBeenCalledWith(
      'tanstack-ai-sandbox-snapshot-sbx-abc123de-snap',
    )
    expect(ref.id).toBe('tanstack-ai-sandbox-snapshot-sbx-abc123de-snap')
  })
})
