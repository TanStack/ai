import { createExecBackedGit } from '@tanstack/ai-sandbox'
import { SandboxFilesystemNotFoundError } from 'modal'
import type { Sandbox } from 'modal'
import type {
  ExecResult,
  ProcessOptions,
  SandboxCapabilities,
  SandboxFsStat,
  SandboxHandle,
  SpawnHandle,
} from '@tanstack/ai-sandbox'

export const MODAL_CAPS: SandboxCapabilities = {
  fs: true,
  exec: true,
  env: true,
  ports: true,
  backgroundProcesses: true,
  writableStdin: true,
  killableProcesses: false,
  snapshots: false,
  networkPolicy: true,
  durableFilesystem: false,
  fork: false,
}

function q(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

function toStat(
  info: Awaited<ReturnType<Sandbox['filesystem']['stat']>>,
): SandboxFsStat {
  switch (info.type) {
    case 'directory':
      return { type: 'dir', mode: info.mode }
    case 'symlink':
      return { type: 'symlink', mode: info.mode }
    case 'file':
      return { type: 'file', mode: info.mode, size: info.size }
    default:
      throw new Error(`modal: unknown file type ${String(info.type)}`)
  }
}

export interface ModalHandleDeps {
  sandbox: Sandbox
  workdir: string
  ports: Array<number>
}

export class ModalHandle implements SandboxHandle {
  readonly id: string
  readonly provider = 'modal'
  readonly workspaceRoot: string
  readonly capabilities = MODAL_CAPS
  readonly fs: SandboxHandle['fs']
  readonly git: SandboxHandle['git']
  readonly process: SandboxHandle['process']
  readonly ports: SandboxHandle['ports']
  readonly env: SandboxHandle['env']

  private readonly sandbox: Sandbox
  private readonly workdir: string
  private readonly exposedPorts: Set<number>
  private readonly envVars: Record<string, string> = {}

  constructor(deps: ModalHandleDeps) {
    this.sandbox = deps.sandbox
    this.id = deps.sandbox.sandboxId
    this.workspaceRoot = deps.workdir
    this.workdir = deps.workdir
    this.exposedPorts = new Set(deps.ports)

    this.process = {
      exec: (command, options) => this.exec(command, options),
      spawn: (command, options) => this.spawn(command, options),
    }
    this.env = {
      set: async (vars) => {
        Object.assign(this.envVars, vars)
      },
    }
    this.git = createExecBackedGit(this.process, this.workspaceRoot)
    this.ports = {
      connect: async (port, options) => {
        options?.signal?.throwIfAborted()
        if (!this.exposedPorts.has(port)) {
          throw new Error(
            `modal: port ${port} was not exposed when the sandbox was created`,
          )
        }
        const tunnels = await this.sandbox.tunnels()
        options?.signal?.throwIfAborted()
        const tunnel = tunnels[port]
        if (!tunnel)
          throw new Error(`modal: no tunnel is available for port ${port}`)
        return { url: tunnel.url }
      },
    }
    this.fs = {
      read: async (path, options) => {
        options?.signal?.throwIfAborted()
        return this.sandbox.filesystem.readText(this.abs(path))
      },
      readBytes: async (path, options) => {
        options?.signal?.throwIfAborted()
        return this.sandbox.filesystem.readBytes(this.abs(path))
      },
      write: async (path, data, options) => {
        options?.signal?.throwIfAborted()
        if (typeof data === 'string') {
          await this.sandbox.filesystem.writeText(data, this.abs(path))
        } else {
          await this.sandbox.filesystem.writeBytes(data, this.abs(path))
        }
      },
      list: async (path, options) => {
        options?.signal?.throwIfAborted()
        return (await this.sandbox.filesystem.listFiles(this.abs(path))).map(
          (entry) => ({
            name: entry.name,
            path: entry.path,
            type:
              toStat(entry).type === 'dir'
                ? ('dir' as const)
                : ('file' as const),
          }),
        )
      },
      mkdir: async (path, options) => {
        options?.signal?.throwIfAborted()
        await this.sandbox.filesystem.makeDirectory(this.abs(path))
      },
      remove: async (path, options) => {
        options?.signal?.throwIfAborted()
        await this.sandbox.filesystem.remove(this.abs(path), {
          recursive: true,
        })
      },
      rename: async (from, to, options) => {
        options?.signal?.throwIfAborted()
        const result = await this.exec(
          `mv -- ${q(this.abs(from))} ${q(this.abs(to))}`,
          options,
        )
        if (result.exitCode !== 0)
          throw new Error(`modal: rename failed: ${result.stderr.trim()}`)
      },
      exists: async (path, options) => {
        options?.signal?.throwIfAborted()
        try {
          await this.sandbox.filesystem.stat(this.abs(path))
          return true
        } catch (error) {
          if (error instanceof SandboxFilesystemNotFoundError) return false
          throw error
        }
      },
      lstat: async (path, options) => {
        options?.signal?.throwIfAborted()
        try {
          return toStat(await this.sandbox.filesystem.stat(this.abs(path)))
        } catch (error) {
          if (error instanceof SandboxFilesystemNotFoundError) return undefined
          throw error
        }
      },
    }
  }

  /** Map the `/workspace` virtual root onto the workdir. */
  private abs(path: string): string {
    if (!path.startsWith('/')) return `${this.workdir}/${path}`
    if (this.workdir === '/workspace') return path
    if (path === '/workspace') return this.workdir
    if (path.startsWith('/workspace/'))
      return `${this.workdir}/${path.slice('/workspace/'.length)}`
    return path
  }

  private commandEnv(extra?: Record<string, string>): Record<string, string> {
    return { ...this.envVars, ...extra }
  }

  private async startProcess(command: string, options?: ProcessOptions) {
    const proc = await this.sandbox.exec(['sh', '-c', command], {
      stdout: 'pipe',
      stderr: 'pipe',
      workdir: options?.cwd ? this.abs(options.cwd) : this.workdir,
      env: this.commandEnv(options?.env),
    })
    options?.signal?.throwIfAborted()
    return proc
  }

  private async exec(
    command: string,
    options?: ProcessOptions,
  ): Promise<ExecResult> {
    options?.signal?.throwIfAborted()
    const proc = await this.startProcess(command, options)
    const running = Promise.all([
      proc.stdout.readText(),
      proc.stderr.readText(),
      proc.wait(),
    ])
    const [stdout, stderr, exitCode] = await this.withAbort(
      running,
      options?.signal,
    )
    return { stdout, stderr, exitCode }
  }

  private async spawn(
    command: string,
    options?: ProcessOptions,
  ): Promise<SpawnHandle> {
    options?.signal?.throwIfAborted()
    const proc = await this.startProcess(command, options)
    const waiting = this.withAbort(proc.wait(), options?.signal)
    // A caller that only reads the streams never observes this rejection.
    waiting.catch(() => undefined)
    const stdin = proc.stdin.getWriter()
    const reader = (stream: ReadableStream<string>): AsyncIterable<string> => ({
      async *[Symbol.asyncIterator]() {
        const streamReader = stream.getReader()
        try {
          while (true) {
            const { done, value } = await streamReader.read()
            if (done) return
            yield value
          }
        } finally {
          streamReader.releaseLock()
        }
      },
    })
    return {
      pid: -1,
      stdout: reader(proc.stdout),
      stderr: reader(proc.stderr),
      stdin: {
        write: (data) => stdin.write(data),
        end: async () => {
          await stdin.close()
          stdin.releaseLock()
        },
      },
      wait: () => waiting,
      // Modal has no kill for one process. The command runs until it exits or
      // the sandbox ends.
      kill: () => Promise.resolve(),
    }
  }

  /**
   * Reject with the abort reason when the signal fires. The command continues
   * to run in the sandbox: Modal has no kill for one process, and the sandbox
   * can hold other work (a journaled agent, for example).
   */
  private async withAbort<T>(
    running: Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    if (!signal) return running
    let onAbort: (() => void) | undefined
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason ?? new Error('aborted'))
      signal.addEventListener('abort', onAbort, { once: true })
      if (signal.aborted) onAbort()
    })
    try {
      return await Promise.race([running, aborted])
    } finally {
      if (onAbort) signal.removeEventListener('abort', onAbort)
    }
  }

  destroy = async (): Promise<void> => {
    await this.sandbox.terminate()
  }
}
