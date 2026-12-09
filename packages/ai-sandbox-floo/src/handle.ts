/**
 * SandboxHandle backed by a Floo cloud sandbox (via the Floo sandbox REST
 * API, see `./client`). Real isolation: commands run in a microVM that
 * attaches only while a command runs; the sandbox's files live in a
 * workspace, so file calls need no machine and the filesystem persists
 * between commands and machines until the sandbox ends.
 *
 * fs is exec-backed except `write`, which uses the native files endpoint:
 * reads, lists and stats run as shell commands through the same exec
 * endpoint `process.exec` uses. Floo sandboxes expose no public ports and
 * the REST exec endpoint is blocking only, so `ports`, `spawn`, snapshots
 * and fork are not advertised: see FLOO_CAPS.
 */
import { Buffer } from 'node:buffer'
import { UnsupportedCapabilityError, createExecBackedGit } from '@tanstack/ai-sandbox'
import { FlooApiError } from './client'
import type { FlooSandboxClient } from './client'
import type {
  ExecResult,
  ProcessOptions,
  SandboxCapabilities,
  SandboxFsStat,
  SandboxHandle,
  SpawnHandle,
} from '@tanstack/ai-sandbox'

export const FLOO_CAPS: SandboxCapabilities = {
  fs: true,
  exec: true,
  env: true,
  // Floo sandboxes do not expose public ports.
  ports: false,
  // The REST exec endpoint runs one command to completion; there is no
  // streaming or background-process endpoint to build spawn() on.
  backgroundProcesses: false,
  writableStdin: false,
  killableProcesses: false,
  // The REST API has no sandbox snapshot endpoint (the Python SDK's memory
  // snapshots are a different surface and are not exposed here).
  snapshots: false,
  // Create accepts `block_network`, so a deny policy maps at create time.
  networkPolicy: true,
  // Files live in the sandbox's workspace and persist across commands and
  // attached machines until the sandbox ends or its timeout elapses.
  durableFilesystem: true,
  fork: false,
}

/** Default working directory inside the sandbox. */
export const DEFAULT_WORKDIR = '/home/user/workspace'

/** POSIX single-quote escape for embedding a value in `sh -c`. */
function q(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

export interface FlooHandleDeps {
  /** Client for the Floo sandbox REST API. */
  client: FlooSandboxClient
  /** Provider-assigned sandbox id. */
  sandboxId: string
  /** Working directory inside the sandbox (the `/workspace` virtual root maps here). */
  workdir: string
}

export class FlooHandle implements SandboxHandle {
  readonly id: string
  readonly provider = 'floo'
  readonly workspaceRoot: string
  readonly capabilities = FLOO_CAPS
  readonly fs: SandboxHandle['fs']
  readonly git: SandboxHandle['git']
  readonly process: SandboxProcessShape
  readonly ports: SandboxHandle['ports']
  readonly env: SandboxHandle['env']

  private readonly client: FlooSandboxClient
  private readonly workdir: string
  private readonly envVars: Record<string, string> = {}

  constructor(deps: FlooHandleDeps) {
    this.client = deps.client
    this.id = deps.sandboxId
    this.workdir = deps.workdir
    this.workspaceRoot = deps.workdir

    this.process = {
      exec: (command, opts) => this.exec(command, opts),
      spawn: () =>
        Promise.reject(
          new UnsupportedCapabilityError(
            'floo sandboxes do not support background processes (spawn)',
          ),
        ),
    }

    this.fs = {
      read: async (p, o) => {
        const r = await this.run(`cat -- ${q(this.abs(p))}`, o?.signal)
        if (r.exitCode !== 0) throw new Error(`floo: read ${p} failed: ${r.stderr.trim()}`)
        return r.stdout
      },
      readBytes: async (p, o) => {
        const r = await this.run(
          `base64 -w 0 -- ${q(this.abs(p))}`,
          o?.signal,
        )
        if (r.exitCode !== 0)
          throw new Error(`floo: readBytes ${p} failed: ${r.stderr.trim()}`)
        return new Uint8Array(Buffer.from(r.stdout.trim(), 'base64'))
      },
      write: async (p, data, o) => {
        o?.signal?.throwIfAborted()
        if (typeof data === 'string') {
          await this.client.writeFile(this.id, this.abs(p), data, o?.signal)
        } else {
          // The files endpoint takes text; bytes ride as a base64 exec so
          // binary writes stay byte-exact.
          const b64 = Buffer.from(data).toString('base64')
          const r = await this.run(
            `mkdir -p -- ${q(parentDir(this.abs(p)))} && printf %s ${q(b64)} | base64 -d > ${q(this.abs(p))}`,
            o?.signal,
          )
          if (r.exitCode !== 0)
            throw new Error(`floo: write ${p} failed: ${r.stderr.trim()}`)
        }
      },
      list: async (p, o) => {
        const abs = this.abs(p)
        const r = await this.run(
          `for e in ${q(abs)}/* ${q(abs)}/.[!.]*; do [ -e "$e" ] || continue; if [ -d "$e" ]; then printf 'dir\t%s\n' "$e"; else printf 'file\t%s\n' "$e"; fi; done`,
          o?.signal,
        )
        if (r.exitCode !== 0) throw new Error(`floo: list ${p} failed: ${r.stderr.trim()}`)
        const base = p.replace(/\/$/, '')
        return r.stdout
          .split('\n')
          .filter((line) => line !== '')
          .map((line) => {
            const [type, full] = line.split('\t') as [string, string]
            const name = full.slice(full.lastIndexOf('/') + 1)
            return {
              name,
              path: `${base}/${name}`,
              type: type === 'dir' ? ('dir' as const) : ('file' as const),
            }
          })
      },
      lstat: async (p, o) => {
        o?.signal?.throwIfAborted()
        return this.lstat(this.abs(p), o?.signal)
      },
      mkdir: async (p, o) => {
        const r = await this.run(`mkdir -p -- ${q(this.abs(p))}`, o?.signal)
        if (r.exitCode !== 0) throw new Error(`floo: mkdir ${p} failed: ${r.stderr.trim()}`)
      },
      remove: async (p, o) => {
        const r = await this.run(`rm -rf -- ${q(this.abs(p))}`, o?.signal)
        if (r.exitCode !== 0) throw new Error(`floo: remove ${p} failed: ${r.stderr.trim()}`)
      },
      rename: async (from, to, o) => {
        const r = await this.run(
          `mkdir -p -- ${q(parentDir(this.abs(to)))} && mv -- ${q(this.abs(from))} ${q(this.abs(to))}`,
          o?.signal,
        )
        if (r.exitCode !== 0)
          throw new Error(`floo: rename ${from} failed: ${r.stderr.trim()}`)
      },
      exists: async (p, o) => {
        const r = await this.run(`test -e ${q(this.abs(p))}`, o?.signal)
        return r.exitCode === 0
      },
    }

    this.git = createExecBackedGit(this.process, this.workspaceRoot)

    this.ports = {
      connect: () =>
        Promise.reject(
          new UnsupportedCapabilityError(
            'floo sandboxes do not expose public ports',
          ),
        ),
    }

    this.env = {
      set: (vars) => {
        Object.assign(this.envVars, vars)
        return Promise.resolve()
      },
    }
  }

  /** Map the conventional `/workspace` virtual root to the sandbox workdir. */
  private abs(p: string): string {
    if (this.workdir === '/workspace') return p
    if (p === '/workspace') return this.workdir
    if (p.startsWith('/workspace/'))
      return `${this.workdir}/${p.slice('/workspace/'.length)}`
    return p
  }

  /**
   * Run a shell command through the exec endpoint. Per-command env rides in
   * argv (`env K=V ... sh -c <cmd>`), never interpolated into the command
   * string, and the working directory is the endpoint's own `workdir` field.
   */
  private async run(
    command: string,
    signal?: AbortSignal,
    opts?: { cwd?: string; env?: Record<string, string> },
  ): Promise<ExecResult> {
    signal?.throwIfAborted()
    const env = { ...this.envVars, ...opts?.env }
    const pairs = Object.entries(env).map(([k, v]) => `${k}=${v}`)
    const argv =
      pairs.length > 0
        ? ['env', ...pairs, 'sh', '-c', command]
        : ['sh', '-c', command]
    const workdir = opts?.cwd ? this.abs(opts.cwd) : this.workdir
    const result = await this.client.exec(this.id, argv, workdir, signal)
    return {
      stdout: result.stdout,
      stderr: result.stderr,
      exitCode: result.exit_code,
    }
  }

  private async exec(
    command: string,
    opts?: ProcessOptions,
  ): Promise<ExecResult> {
    return this.run(command, opts?.signal, {
      ...(opts?.cwd !== undefined ? { cwd: opts.cwd } : {}),
      ...(opts?.env !== undefined ? { env: opts.env } : {}),
    })
  }

  private async lstat(
    path: string,
    signal?: AbortSignal,
  ): Promise<SandboxFsStat | undefined> {
    const r = await this.run(
      `stat -c '%f:%s' -- ${q(path)} 2>/dev/null || printf missing`,
      signal,
    )
    const out = r.stdout.trim()
    if (out === 'missing') return undefined
    const match = /^([0-9a-fA-F]+):(\d+)$/.exec(out)
    const modeHex = match?.[1]
    const sizeText = match?.[2]
    if (modeHex === undefined || sizeText === undefined)
      throw new Error(`floo: invalid lstat output: ${out}`)
    const mode = Number.parseInt(modeHex, 16)
    const size = Number(sizeText)
    const type = mode & 0xf000
    if (type === 0x8000) return { type: 'file', mode, size }
    if (type === 0x4000) return { type: 'dir', mode }
    if (type === 0xa000) return { type: 'symlink', mode }
    return { type: 'other', mode }
  }

  async destroy(): Promise<void> {
    try {
      await this.client.terminate(this.id)
    } catch (error) {
      // Already ended (timeout or a prior terminate) is success.
      if (error instanceof FlooApiError && error.isNotFound) return
      throw error
    }
  }
}

type SandboxProcessShape = SandboxHandle['process'] & {
  spawn: (command: string, options?: ProcessOptions) => Promise<SpawnHandle>
}

function parentDir(path: string): string {
  const idx = path.lastIndexOf('/')
  return idx <= 0 ? '/' : path.slice(0, idx)
}
