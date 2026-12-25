import { describe, expect, it, vi } from 'vitest'
import { ModalHandle, MODAL_CAPS } from '../src/handle'

vi.mock('modal', () => ({
  SandboxFilesystemNotFoundError: class SandboxFilesystemNotFoundError extends Error {},
}))

function handleFixture() {
  const sandbox = {
    sandboxId: 'sb-1',
    exec: vi.fn(),
    terminate: vi.fn(async () => undefined),
    tunnels: vi.fn(async () => ({ 3000: { url: 'https://tunnel.modal.run' } })),
    filesystem: {
      readText: vi.fn(async () => 'text'),
      readBytes: vi.fn(async () => new Uint8Array([1, 2])),
      writeText: vi.fn(async () => undefined),
      writeBytes: vi.fn(async () => undefined),
      listFiles: vi.fn(async () => [
        {
          name: 'a.txt',
          path: '/workspace/a.txt',
          type: 'file',
          mode: 0o100644,
          size: 4,
        },
      ]),
      makeDirectory: vi.fn(async () => undefined),
      remove: vi.fn(async () => undefined),
      stat: vi.fn(async () => ({ type: 'file', mode: 0o100644, size: 4 })),
    },
  }
  const handle = new ModalHandle({
    sandbox: sandbox as never,
    workdir: '/workspace',
    ports: [3000],
  })
  return { handle, sandbox }
}

describe('ModalHandle', () => {
  it('maps filesystem calls to Modal native operations', async () => {
    const { handle, sandbox } = handleFixture()
    await expect(handle.fs.read('a.txt')).resolves.toBe('text')
    await handle.fs.write('a.txt', new Uint8Array([4]))
    await expect(handle.fs.list('/workspace')).resolves.toEqual([
      { name: 'a.txt', path: '/workspace/a.txt', type: 'file' },
    ])
    expect(sandbox.filesystem.readText).toHaveBeenCalledWith('/workspace/a.txt')
    expect(sandbox.filesystem.writeBytes).toHaveBeenCalledWith(
      new Uint8Array([4]),
      '/workspace/a.txt',
    )
    expect(await handle.fs.lstat?.('a.txt')).toEqual({
      type: 'file',
      mode: 0o100644,
      size: 4,
    })
  })

  it('executes a shell command with cwd and merged environment', async () => {
    const { handle, sandbox } = handleFixture()
    const out = new ReadableStream<string>({
      start: (controller) => {
        controller.enqueue('out')
        controller.close()
      },
    })
    const err = new ReadableStream<string>({
      start: (controller) => {
        controller.enqueue('err')
        controller.close()
      },
    })
    sandbox.exec.mockResolvedValue({
      stdout: {
        readText: () =>
          out
            .getReader()
            .read()
            .then(({ value }) => value ?? ''),
      },
      stderr: {
        readText: () =>
          err
            .getReader()
            .read()
            .then(({ value }) => value ?? ''),
      },
      stdin: { writeText: vi.fn(), close: vi.fn() },
      wait: async () => 7,
    })
    await handle.env.set({ BASE: 'base' })
    await expect(
      handle.process.exec('echo hi', { cwd: 'src', env: { LOCAL: 'yes' } }),
    ).resolves.toEqual({
      stdout: 'out',
      stderr: 'err',
      exitCode: 7,
    })
    expect(sandbox.exec).toHaveBeenCalledWith(['sh', '-c', 'echo hi'], {
      stdout: 'pipe',
      stderr: 'pipe',
      workdir: '/workspace/src',
      env: { BASE: 'base', LOCAL: 'yes' },
    })
  })

  it('streams spawned output and writes interactive stdin', async () => {
    const { handle, sandbox } = handleFixture()
    const stream = (text: string) =>
      new ReadableStream<string>({
        start: (controller) => {
          controller.enqueue(text)
          controller.close()
        },
      })
    const writeText = vi.fn(async (_chunk: string) => undefined)
    const close = vi.fn(async () => undefined)
    sandbox.exec.mockResolvedValue({
      stdout: stream('out'),
      stderr: stream('err'),
      stdin: new WritableStream<string>({
        write: writeText,
        close,
      }),
      wait: async () => 0,
    })

    const process = await handle.process.spawn('cat')
    const stdout: Array<string> = []
    const stderr: Array<string> = []
    for await (const chunk of process.stdout) stdout.push(chunk)
    for await (const chunk of process.stderr) stderr.push(chunk)
    await process.stdin.write('input')
    await process.stdin.end()
    await expect(process.wait()).resolves.toBe(0)
    expect(sandbox.exec).toHaveBeenCalledWith(['sh', '-c', 'cat'], {
      stdout: 'pipe',
      stderr: 'pipe',
      workdir: '/workspace',
      env: {},
    })
    expect(stdout).toEqual(['out'])
    expect(stderr).toEqual(['err'])
    expect(writeText.mock.calls[0]?.[0]).toBe('input')
    expect(close).toHaveBeenCalledOnce()
  })

  it('rejects an aborted command and leaves the sandbox running', async () => {
    const { handle, sandbox } = handleFixture()
    sandbox.exec.mockResolvedValue({
      stdout: { readText: () => new Promise<string>(() => {}) },
      stderr: { readText: async () => '' },
      wait: async () => 0,
    })
    const controller = new AbortController()
    const running = handle.process.exec('sleep 60', {
      signal: controller.signal,
    })
    await Promise.resolve()
    controller.abort(new Error('cancelled'))
    await expect(running).rejects.toThrow('cancelled')
    expect(sandbox.terminate).not.toHaveBeenCalled()
  })

  it('rejects an aborted spawned wait, and kill resolves', async () => {
    const { handle, sandbox } = handleFixture()
    sandbox.exec.mockResolvedValue({
      stdout: new ReadableStream<string>(),
      stderr: new ReadableStream<string>(),
      stdin: new WritableStream<string>(),
      wait: () => new Promise<number>(() => {}),
    })
    const controller = new AbortController()
    const process = await handle.process.spawn('sleep 60', {
      signal: controller.signal,
    })

    await expect(process.kill()).resolves.toBeUndefined()
    controller.abort(new Error('cancelled'))
    await expect(process.wait()).rejects.toThrow('cancelled')
    expect(sandbox.terminate).not.toHaveBeenCalled()
  })

  it('maps the /workspace root to a custom workdir', async () => {
    const { sandbox } = handleFixture()
    const handle = new ModalHandle({
      sandbox: sandbox as never,
      workdir: '/app',
      ports: [],
    })
    await handle.fs.read('/workspace/a.txt')
    await handle.fs.read('b.txt')
    await handle.fs.read('/etc/hosts')
    expect(sandbox.filesystem.readText.mock.calls).toEqual([
      ['/app/a.txt'],
      ['/app/b.txt'],
      ['/etc/hosts'],
    ])
  })

  it('reports file types from the SDK and rejects an unknown one', async () => {
    const { handle, sandbox } = handleFixture()
    sandbox.filesystem.stat.mockResolvedValue({
      type: 'symlink',
      mode: 0o120777,
      size: 0,
    })
    expect(await handle.fs.lstat?.('link')).toEqual({
      type: 'symlink',
      mode: 0o120777,
    })
    sandbox.filesystem.stat.mockResolvedValue({
      type: 'socket',
      mode: 0,
      size: 0,
    })
    await expect(handle.fs.lstat?.('sock')).rejects.toThrow(/unknown file type/)
  })

  it('keeps process killing disabled and rejects unconfigured ports', async () => {
    const { handle } = handleFixture()
    expect(MODAL_CAPS.killableProcesses).toBe(false)
    await expect(handle.ports.connect(8080)).rejects.toThrow(/not exposed/)
    await expect(handle.ports.connect(3000)).resolves.toEqual({
      url: 'https://tunnel.modal.run',
    })
  })
})
