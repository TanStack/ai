/**
 * SandboxHandle backed by a kosa8 Cloud sandbox (via `@kosa8/sdk`). Real
 * isolation: every sandbox is its own Cloud Hypervisor microVM on kosa8's
 * hosts, and fs/exec/git operate inside it. Paths are real sandbox paths
 * (default workdir `/workspace`, which is also kosa8's own default).
 *
 * fs uses the native files API (`GET`/`PUT /v1/sandboxes/{id}/files`), so
 * reads and writes carry bytes rather than shelling out through base64.
 * `rename`, `exists` and `lstat` have no files-API verb and run over exec;
 * every kosa8 template provides `sh`, `stat` and coreutils.
 *
 * NOTE: kosa8's exec has no stdin channel at all — neither the buffered nor
 * the streaming form accepts one — so {@link SandboxCapabilities.writableStdin}
 * is false and `stdin.write` throws rather than silently dropping bytes.
 */
import {
  UnsupportedCapabilityError,
  createExecBackedGit,
} from '@tanstack/ai-sandbox'
import type { CloudBackgroundExec, CloudSandbox } from '@kosa8/sdk/cloud'
import type {
  ExecResult,
  ProcessOptions,
  SandboxCapabilities,
  SandboxChannel,
  SandboxFsStat,
  SandboxHandle,
  SnapshotRef,
  SpawnHandle,
} from '@tanstack/ai-sandbox'

export const DEFAULT_WORKDIR = '/workspace'

export const KOSA8_CAPS: SandboxCapabilities = {
  fs: true,
  exec: true,
  env: true,
  ports: true,
  backgroundProcesses: true,
  // FALSE because kosa8 has no stdin channel to offer, not because one is
  // unproven: `POST /v1/sandboxes/{id}/exec` takes `cmd`, `image`, `env`,
  // `stream`, `background` and `timeout_s`, and nothing else. The streaming
  // form is NDJSON out only. A harness that feeds a prompt over stdin must
  // write it to a file and redirect, which is what `false` tells it to do.
  writableStdin: false,
  // TRUE, and MEASURED against a real kosa8 sandbox on 2026-12-17 rather than
  // asserted. `kill()` calls `POST …/exec/{exec}/stop`, which runs in the
  // sandbox's own container and signals the command's process GROUP (TERM,
  // then KILL 5 s later), so a child is reaped with its parent rather than
  // leaking the way a client-side abort does.
  //
  // What was measured, in sandbox sbx_SYkSHnWFZnA2IyxZmqxGaQZf: a background
  // `while :; do date +%s%N > /workspace/alive; sleep 1; done` stamped the
  // file every second; after stop the stamp was identical across the next
  // three seconds and `ps -eo args | grep -c '[s]leep 1'` read 0. The process
  // is gone, not merely detached from this client.
  //
  // One shape is NOT covered and does not affect this flag: a command that
  // forks a worker and returns at once (`setsid worker & echo started`) has
  // already exited by the time stop arrives, so stop answers "exited" and,
  // on hosts before kosa8/kosa8#1017, swept nothing. `spawn()` does not
  // produce that shape — it streams a foreground process — but a command
  // given to it that daemonizes itself would leak on such a host.
  killableProcesses: true,
  snapshots: true,
  // kosa8 enforces egress per sandbox on the host, outside the guest, so a
  // process inside cannot lift its own policy.
  networkPolicy: true,
  // A kosa8 sandbox is persistent by default: files and background processes
  // survive sleep, and the next command wakes it.
  durableFilesystem: true,
  fork: true,
}

/** POSIX single-quote escape for embedding paths in `sh -c`. */
function q(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/** A command string run through `sh`, in `cwd` when one is given. */
function shell(command: string, cwd?: string): Array<string> {
  return ['sh', '-c', cwd ? `cd ${q(cwd)} && ${command}` : command]
}

function parseLstat(output: string): SandboxFsStat | undefined {
  const fields = /^(?<mode>[0-9a-fA-F]+):(?<size>\d+)$/.exec(output.trim())
  const mode = fields?.groups?.mode
  const size = fields?.groups?.size
  if (!mode || !size) return undefined
  const parsedMode = Number.parseInt(mode, 16)
  const parsedSize = Number(size)
  if (
    !Number.isSafeInteger(parsedMode) ||
    !Number.isSafeInteger(parsedSize) ||
    parsedSize < 0
  )
    return undefined
  switch (parsedMode & 0xf000) {
    case 0x8000:
      return { type: 'file', mode: parsedMode, size: parsedSize }
    case 0x4000:
      return { type: 'dir', mode: parsedMode }
    case 0xa000:
      return { type: 'symlink', mode: parsedMode }
    default:
      return { type: 'other', mode: parsedMode }
  }
}

/** Lines out of a kosa8 background command's follow stream, as chunks. */
async function* chunksOf(
  lines: AsyncIterable<string>,
): AsyncIterable<string> {
  for await (const line of lines) yield line.endsWith('\n') ? line : `${line}\n`
}

/** An iterable that yields nothing and ends at once. */
// eslint-disable-next-line require-yield
async function* empty(): AsyncIterable<string> {
  return
}

export interface Kosa8HandleDeps {
  sandbox: CloudSandbox
  workdir?: string
  /** Env merged into every exec, including what `env.set` has added. */
  env?: Record<string, string>
  /** Forks the sandbox; the provider supplies it so handles stay cheap. */
  forkOne?: () => Promise<SandboxHandle>
}

/**
 * A kosa8 background command presented as a {@link SpawnHandle}.
 *
 * kosa8 merges a background command's stdout and stderr into one output file
 * (`…/{id}.out`), as its own API documents, so `stderr` yields nothing and
 * everything arrives on `stdout`. Splitting them would mean a second channel
 * kosa8 does not have.
 */
class Kosa8Spawn implements SpawnHandle {
  readonly stdout: AsyncIterable<string>
  readonly stderr: AsyncIterable<string> = empty()
  private exit: number | null = null

  constructor(private readonly bg: CloudBackgroundExec) {
    this.stdout = chunksOf(bg.follow())
  }

  get pid(): number {
    // kosa8 reports the pid inside the sandbox; 0 until the host has it.
    return this.bg.info.pid ?? 0
  }

  readonly stdin = {
    write: async (): Promise<void> => {
      throw new UnsupportedCapabilityError(
        'writableStdin',
        'kosa8 exec has no stdin channel; write the input to a file and redirect it',
      )
    },
    end: async (): Promise<void> => {
      // Nothing to close: there was never a stdin to send EOF on.
    },
  }

  async wait(): Promise<number> {
    const done = await this.bg.wait()
    this.exit = done.exit ?? 0
    return this.exit
  }

  async kill(): Promise<void> {
    await this.bg.stop()
  }
}

export class Kosa8Handle implements SandboxHandle {
  readonly provider = 'kosa8'
  readonly capabilities = KOSA8_CAPS
  readonly workspaceRoot: string
  readonly fs: SandboxHandle['fs']
  readonly git: SandboxHandle['git']
  readonly process: SandboxHandle['process']
  readonly ports: SandboxHandle['ports']
  readonly env: SandboxHandle['env']

  private readonly sandbox: CloudSandbox
  private readonly extraEnv: Record<string, string>
  private readonly forkOne?: () => Promise<SandboxHandle>

  constructor(deps: Kosa8HandleDeps) {
    this.sandbox = deps.sandbox
    this.workspaceRoot = deps.workdir ?? DEFAULT_WORKDIR
    this.extraEnv = { ...deps.env }
    this.forkOne = deps.forkOne

    const files = this.sandbox.files
    const at = (path: string): string =>
      path.startsWith('/') ? path : `${this.workspaceRoot.replace(/\/$/, '')}/${path}`

    this.fs = {
      read: (path) => files.readText(at(path)),
      readBytes: (path) => files.read(at(path)),
      write: async (path, data) => {
        await files.write(at(path), data)
      },
      list: async (path) => {
        const entries = await files.list(at(path))
        return entries.map((e) => ({
          name: e.name ?? e.path.split('/').pop() ?? e.path,
          path: e.path,
          type: e.type === 'dir' ? ('dir' as const) : ('file' as const),
        }))
      },
      mkdir: async (path) => {
        await files.mkdir(at(path))
      },
      remove: async (path) => {
        await files.delete(at(path), { recursive: true })
      },
      rename: async (from, to) => {
        const r = await this.exec(
          `mv -- ${q(at(from))} ${q(at(to))}`,
          undefined,
        )
        if (r.exitCode !== 0)
          throw new Error(`rename failed: ${r.stderr || r.stdout}`)
      },
      exists: async (path) => {
        const r = await this.exec(`test -e ${q(at(path))}`, undefined)
        return r.exitCode === 0
      },
      lstat: async (path) => {
        const r = await this.exec(
          `stat -c '%f:%s' -- ${q(at(path))} 2>/dev/null`,
          undefined,
        )
        if (r.exitCode !== 0) return undefined
        return parseLstat(r.stdout)
      },
    }

    this.process = {
      exec: (command, options) => this.exec(command, options),
      spawn: async (command, options) => {
        const bg = await this.sandbox.execBackground(
          shell(command, options?.cwd ?? this.workspaceRoot),
          { env: this.envFor(options) },
        )
        return new Kosa8Spawn(bg)
      },
    }

    this.git = createExecBackedGit(this.process, this.workspaceRoot)

    this.ports = {
      connect: async (port): Promise<SandboxChannel> => {
        const preview = await this.sandbox.previews.create(port)
        return preview.token
          ? {
              url: preview.url,
              token: preview.token,
              headers: { 'X-Kosa8-Preview-Token': preview.token },
            }
          : { url: preview.url }
      },
    }

    this.env = {
      set: async (vars) => {
        // kosa8 fixes a sandbox's environment at create, so later variables are
        // merged into each exec instead. They reach every command this handle
        // runs, including background ones, which is what callers rely on; they
        // are NOT visible to a process started by some other client.
        Object.assign(this.extraEnv, vars)
      },
    }
  }

  get id(): string {
    return this.sandbox.id
  }

  private envFor(options?: ProcessOptions): Record<string, string> | undefined {
    const merged = { ...this.extraEnv, ...options?.env }
    return Object.keys(merged).length ? merged : undefined
  }

  private async exec(
    command: string,
    options: ProcessOptions | undefined,
  ): Promise<ExecResult> {
    const stream = await this.sandbox.execStream(
      shell(command, options?.cwd ?? this.workspaceRoot),
      { env: this.envFor(options), signal: options?.signal },
    )
    const result = await stream.result()
    return {
      stdout: result.stdout,
      stderr: result.stderr,
      // kosa8 reports null when the host could not collect a status; the
      // contract is a number, and a missing status is a failure, not a 0.
      exitCode: result.exitCode ?? 1,
    }
  }

  async snapshot(label?: string): Promise<SnapshotRef> {
    const snap = await this.sandbox.snapshot(label)
    return label === undefined ? { id: snap.id } : { id: snap.id, label }
  }

  async fork(): Promise<SandboxHandle> {
    if (!this.forkOne)
      throw new UnsupportedCapabilityError(
        'fork',
        'this handle was built without a fork function',
      )
    return this.forkOne()
  }

  async destroy(): Promise<void> {
    await this.sandbox.delete()
  }
}
