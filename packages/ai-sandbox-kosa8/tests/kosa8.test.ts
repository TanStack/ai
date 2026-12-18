import { describe, expect, it } from 'vitest'
import { UnsupportedCapabilityError } from '@tanstack/ai-sandbox'
import { DEFAULT_WORKDIR, KOSA8_CAPS, Kosa8Handle } from '../src/handle'
import type { CloudSandbox } from '@kosa8/sdk/cloud'
import type { SandboxHandle } from '@tanstack/ai-sandbox'

/**
 * A CloudSandbox stub that records what the handle asked the SDK to do. The
 * real SDK is only exercised against a live sandbox (see the live suite),
 * so these tests fix the mapping, not kosa8's behavior.
 */
function stub(
  overrides: Partial<Record<string, unknown>> = {},
): { sandbox: CloudSandbox; calls: Array<{ what: string; args: unknown }> } {
  const calls: Array<{ what: string; args: unknown }> = []
  const record = (what: string) => (args: unknown) => {
    calls.push({ what, args })
  }
  const sandbox = {
    id: 'sbx_test',
    state: 'running',
    info: { id: 'sbx_test', state: 'running', pid: null },
    files: {
      readText: async (path: string) => {
        calls.push({ what: 'readText', args: path })
        return 'contents'
      },
      read: async (path: string) => {
        calls.push({ what: 'read', args: path })
        return new Uint8Array([1, 2, 3])
      },
      write: async (path: string, data: unknown) => {
        calls.push({ what: 'write', args: { path, data } })
        return { path }
      },
      list: async (path: string) => {
        calls.push({ what: 'list', args: path })
        return [
          { name: 'a.txt', path: `${path}/a.txt`, type: 'file' },
          { path: `${path}/sub`, type: 'dir' },
        ]
      },
      mkdir: async (path: string) => {
        calls.push({ what: 'mkdir', args: path })
        return { path }
      },
      delete: async (path: string, opts: unknown) => {
        calls.push({ what: 'delete', args: { path, opts } })
      },
    },
    execStream: async (cmd: Array<string>, opts: unknown) => {
      calls.push({ what: 'execStream', args: { cmd, opts } })
      const canned = (overrides.exec as Record<string, unknown>) ?? {}
      return {
        result: async () => ({
          stdout: (canned.stdout as string) ?? '',
          stderr: (canned.stderr as string) ?? '',
          exitCode: 'exitCode' in canned ? canned.exitCode : 0,
        }),
      }
    },
    execBackground: async (cmd: Array<string>, opts: unknown) => {
      calls.push({ what: 'execBackground', args: { cmd, opts } })
      return {
        info: { pid: 4242 },
        follow: async function* () {
          yield 'line one'
          yield 'line two\n'
        },
        wait: async () => ({ exit: 7 }),
        stop: async () => {
          calls.push({ what: 'stop', args: null })
          return { id: 'bg_1', state: 'stopping' as const }
        },
      }
    },
    previews: {
      create: async (port: number) => {
        calls.push({ what: 'previews.create', args: port })
        return {
          port,
          public: false,
          url: `https://p-${port}.kosa8labs.com`,
          host: `p-${port}.kosa8labs.com`,
          ...(overrides.previewToken === false ? {} : { token: 'tok_abc' }),
        }
      },
    },
    snapshot: async (name?: string) => {
      calls.push({ what: 'snapshot', args: name })
      return { id: 'snap_1', name: name ?? null }
    },
    delete: record('delete-sandbox'),
  } as unknown as CloudSandbox
  return { sandbox, calls }
}

const handleOf = (
  overrides?: Partial<Record<string, unknown>>,
  deps?: { env?: Record<string, string>; workdir?: string },
) => {
  const { sandbox, calls } = stub(overrides)
  return {
    handle: new Kosa8Handle({ sandbox, ...deps }),
    calls,
  }
}

const execOf = (calls: Array<{ what: string; args: unknown }>) =>
  calls
    .filter((c) => c.what === 'execStream')
    .map((c) => c.args as { cmd: Array<string>; opts: { env?: unknown } })

describe('capabilities', () => {
  it('declares what kosa8 actually offers', () => {
    expect(KOSA8_CAPS).toEqual({
      fs: true,
      exec: true,
      env: true,
      ports: true,
      backgroundProcesses: true,
      writableStdin: false,
      killableProcesses: true,
      snapshots: true,
      networkPolicy: true,
      durableFilesystem: true,
      fork: true,
    })
  })

  // writableStdin is false because the API has no stdin field at all, so this
  // is not a flag awaiting a measurement: flipping it would make stdin.write
  // claim to deliver bytes that kosa8 has nowhere to put.
  it('refuses stdin rather than dropping it silently', async () => {
    const { handle } = handleOf()
    const spawned = await handle.process.spawn('sleep 30')
    await expect(spawned.stdin.write('hello')).rejects.toBeInstanceOf(
      UnsupportedCapabilityError,
    )
    // end() is a no-op, not a throw: there is no EOF to send.
    await expect(spawned.stdin.end()).resolves.toBeUndefined()
  })
})

describe('exec', () => {
  it('runs through sh in the workspace root', async () => {
    const { handle, calls } = handleOf({ exec: { stdout: 'hi', exitCode: 0 } })
    const r = await handle.process.exec('echo hi')
    expect(r).toEqual({ stdout: 'hi', stderr: '', exitCode: 0 })
    expect(execOf(calls)[0]?.cmd).toEqual([
      'sh',
      '-c',
      `cd '${DEFAULT_WORKDIR}' && echo hi`,
    ])
  })

  it('honors cwd and quotes it', async () => {
    const { handle, calls } = handleOf()
    await handle.process.exec('pwd', { cwd: "/tmp/it's here" })
    expect(execOf(calls)[0]?.cmd[2]).toBe(`cd '/tmp/it'\\''s here' && pwd`)
  })

  // kosa8 answers exitCode null when the host could not collect a status. The
  // contract is a number, and reporting 0 there would turn a lost command into
  // a success — the one mistranslation that silently passes a failing step.
  it('maps a missing exit status to a failure, not to 0', async () => {
    const { handle } = handleOf({ exec: { exitCode: null } })
    expect((await handle.process.exec('true')).exitCode).toBe(1)
  })

  it('merges env.set into later commands, with per-call env winning', async () => {
    const { handle, calls } = handleOf({}, { env: { FROM_CREATE: '1' } })
    await handle.env.set({ ADDED: 'yes', FROM_CREATE: 'overridden' })
    await handle.process.exec('env', { env: { PER_CALL: 'x' } })
    expect(execOf(calls)[0]?.opts.env).toEqual({
      FROM_CREATE: 'overridden',
      ADDED: 'yes',
      PER_CALL: 'x',
    })
  })
})

describe('fs', () => {
  it('resolves relative paths against the workspace root', async () => {
    const { handle, calls } = handleOf()
    await handle.fs.read('notes.md')
    await handle.fs.read('/etc/hosts')
    expect(calls.filter((c) => c.what === 'readText').map((c) => c.args)).toEqual(
      [`${DEFAULT_WORKDIR}/notes.md`, '/etc/hosts'],
    )
  })

  it('removes recursively, so a directory is not left behind', async () => {
    const { handle, calls } = handleOf()
    await handle.fs.remove('build')
    expect(calls.find((c) => c.what === 'delete')?.args).toEqual({
      path: `${DEFAULT_WORKDIR}/build`,
      opts: { recursive: true },
    })
  })

  it('names a listed entry that the API returned without one', async () => {
    const { handle } = handleOf()
    expect(await handle.fs.list('.')).toEqual([
      { name: 'a.txt', path: `${DEFAULT_WORKDIR}/./a.txt`, type: 'file' },
      { name: 'sub', path: `${DEFAULT_WORKDIR}/./sub`, type: 'dir' },
    ])
  })

  it('reports a failed rename instead of resolving quietly', async () => {
    const { handle } = handleOf({ exec: { exitCode: 1, stderr: 'no such file' } })
    await expect(handle.fs.rename('a', 'b')).rejects.toThrow('no such file')
  })

  it('reads exists from the exit status', async () => {
    expect(await handleOf({ exec: { exitCode: 0 } }).handle.fs.exists('a')).toBe(
      true,
    )
    expect(await handleOf({ exec: { exitCode: 1 } }).handle.fs.exists('a')).toBe(
      false,
    )
  })

  it('parses lstat modes into the contract types', async () => {
    const stat = async (hex: string, size = '12') =>
      handleOf({ exec: { exitCode: 0, stdout: `${hex}:${size}\n` } }).handle.fs.lstat?.(
        'x',
      )
    expect(await stat('81a4')).toEqual({ type: 'file', mode: 0x81a4, size: 12 })
    expect(await stat('41ed')).toEqual({ type: 'dir', mode: 0x41ed })
    expect(await stat('a1ff')).toEqual({ type: 'symlink', mode: 0xa1ff })
    expect(await stat('c1b0')).toEqual({ type: 'other', mode: 0xc1b0 })
    // Garbage is undefined, never a wrong type.
    expect(
      await handleOf({ exec: { exitCode: 0, stdout: 'nonsense' } }).handle.fs.lstat?.(
        'x',
      ),
    ).toBeUndefined()
    // A missing path is undefined rather than a throw.
    expect(
      await handleOf({ exec: { exitCode: 1 } }).handle.fs.lstat?.('gone'),
    ).toBeUndefined()
  })
})

describe('spawn', () => {
  it('streams output as newline-terminated chunks', async () => {
    const { handle } = handleOf()
    const spawned = await handle.process.spawn('tail -f log')
    const chunks: Array<string> = []
    for await (const c of spawned.stdout) chunks.push(c)
    expect(chunks).toEqual(['line one\n', 'line two\n'])
    // kosa8 merges stderr into the one output file, so stderr ends at once
    // rather than hanging a consumer that awaits it.
    const errs: Array<string> = []
    for await (const c of spawned.stderr) errs.push(c)
    expect(errs).toEqual([])
  })

  it('reports the pid and the exit status the host recorded', async () => {
    const { handle } = handleOf()
    const spawned = await handle.process.spawn('sleep 1')
    expect(spawned.pid).toBe(4242)
    expect(await spawned.wait()).toBe(7)
  })

  it('kills through the host, not by abandoning the client', async () => {
    const { handle, calls } = handleOf()
    const spawned = await handle.process.spawn('sleep 30')
    await spawned.kill()
    expect(calls.some((c) => c.what === 'stop')).toBe(true)
  })
})

describe('ports', () => {
  it('passes a preview token as a header as well as a field', async () => {
    const { handle } = handleOf()
    expect(await handle.ports.connect(3000)).toEqual({
      url: 'https://p-3000.kosa8labs.com',
      token: 'tok_abc',
      headers: { 'X-Kosa8-Preview-Token': 'tok_abc' },
    })
  })

  it('omits the token entirely for a public preview', async () => {
    const { handle } = handleOf({ previewToken: false })
    expect(await handle.ports.connect(8080)).toEqual({
      url: 'https://p-8080.kosa8labs.com',
    })
  })
})

describe('snapshot and fork', () => {
  it('returns the snapshot id, and a label only when one was given', async () => {
    const { handle } = handleOf()
    expect(await handle.snapshot?.()).toEqual({ id: 'snap_1' })
    expect(await handle.snapshot?.('before-migrate')).toEqual({
      id: 'snap_1',
      label: 'before-migrate',
    })
  })

  it('forks through the provider-supplied function', async () => {
    const { sandbox } = stub()
    const child = { id: 'sbx_child' } as unknown as SandboxHandle
    const handle = new Kosa8Handle({ sandbox, forkOne: async () => child })
    expect(await handle.fork?.()).toBe(child)
  })

  // The capability says fork is available, so a handle built without the
  // function must say so plainly rather than fail somewhere deeper.
  it('refuses to fork when it was built without a fork function', async () => {
    const { sandbox } = stub()
    await expect(
      new Kosa8Handle({ sandbox }).fork?.(),
    ).rejects.toBeInstanceOf(UnsupportedCapabilityError)
  })
})
