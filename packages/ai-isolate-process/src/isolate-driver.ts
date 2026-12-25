import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  UidPool,
  checkLinuxIsolation,
  claimUidRange,
  launchArgv,
  reapUid,
} from './linux'
import { defaultExecArgv } from './permission'
import {
  LineReader,
  MAX_MESSAGE_BYTES,
  ProtocolError,
  parseExecutorMessage,
} from './protocol'
import type { ChildProcessByStdio } from 'node:child_process'
import type { Readable, Writable } from 'node:stream'
import type {
  ExecutionResult,
  IsolateConfig,
  IsolateContext,
  ToolBinding,
} from '@tanstack/ai-isolate'
import type { Argv } from './linux'
import type { ExecutorMessage, HostMessage } from './protocol'
import type {
  ProcessEngine,
  ProcessIsolateDriver,
  ProcessIsolateDriverConfig,
} from './types'

const DEFAULT_ENGINE: ProcessEngine = {
  module: '@tanstack/ai-isolate-quickjs',
  export: 'createQuickJSIsolateDriver',
}

// The built package has executor.js next to this file. Under Vitest and other TypeScript runners this file is a .ts file.
const DEFAULT_EXECUTOR = join(
  dirname(fileURLToPath(import.meta.url)),
  import.meta.url.endsWith('.ts') ? 'executor.ts' : 'executor.js',
)

/** How long after the timeout the executor may take to report on its own before it is killed. */
const KILL_GRACE_MS = 1000
/** How long a new executor may take to load its engine. */
const START_TIMEOUT_MS = 10_000
/** How much of the end of stderr is kept, for errors about an executor that did not start. */
const STDERR_TAIL_CHARS = 2048
/** After this much stderr the host stops reading it. */
const MAX_STDERR_BYTES = 1024 * 1024
/**
 * On Linux the host stops an executor that holds more than `memoryLimit` plus this much memory. The engine enforces
 * `memoryLimit` itself, but not for every way to allocate (QuickJS WASM lets a string loop grow to about 2 GB). The
 * executor needs about 100 MB for Node and the engine before any program runs.
 */
const MEMORY_OVERHEAD_MB = 256
/** How often the host checks the memory of an executor, in milliseconds. */
const MEMORY_POLL_MS = 100

/** Node fires a timer with a longer delay after 1 ms, and the host adds `KILL_GRACE_MS` to the timeout. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1 - KILL_GRACE_MS

function validateTimeout(timeout: number): number {
  if (!Number.isFinite(timeout) || timeout <= 0 || timeout > MAX_TIMEOUT_MS) {
    throw new Error(
      `timeout must be a positive number of ${MAX_TIMEOUT_MS} ms or less`,
    )
  }
  return timeout
}

function validateMemoryLimit(memoryLimit: number): number {
  if (!Number.isSafeInteger(memoryLimit) || memoryLimit <= 0) {
    throw new Error('memoryLimit must be a positive integer (MB)')
  }
  return memoryLimit
}

function validateCount(name: string, value: number, min: number): number {
  if (!Number.isSafeInteger(value) || value < min) {
    throw new Error(`${name} must be an integer of ${min} or more`)
  }
  return value
}

function failure(name: string, message: string): ExecutionResult<never> {
  return { success: false, error: { name, message }, logs: [] }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  try {
    return String(error)
  } catch {
    return 'Unknown error' // for example Object.create(null), which has no toString
  }
}

/** The resident memory of a process in MB. Linux only: it reads /proc. */
function residentMb(pid: number): number | undefined {
  try {
    const kb = /^VmRSS:\s+(\d+) kB/m.exec(
      readFileSync(`/proc/${pid}/status`, 'utf8'),
    )
    return kb?.[1] === undefined ? undefined : Number(kb[1]) / 1024
  } catch {
    return undefined // the process is gone
  }
}

/** One child process. It runs a single execution. */
interface Executor {
  child: ChildProcessByStdio<Writable, Readable, Readable>
  uid: number | undefined
  /** Settles when the executor reported that its engine is loaded, or when it failed to start. */
  ready: Promise<void>
  /** Resolves when the process is gone and everything it wrote was read. */
  closed: Promise<void>
  hasClosed: () => boolean
  stderrTail: () => string
  /** Whether stderr said V8 ran out of memory. */
  ranOutOfMemory: () => boolean
  send: (line: string) => void
  /** Gets every message the executor sends. Throws a `ProtocolError` for one it does not expect. */
  onMessage: (message: ExecutorMessage) => void
  /** Called when the executor breaks the protocol. */
  onFault: (error: Error) => void
}

/** Encodes a message as one line. Throws when it holds a value JSON cannot carry. */
function encode(message: HostMessage): string {
  return `${JSON.stringify(message)}\n`
}

/** Runs the tool the executor asked for. A failing tool is an answer, not an error. */
async function runTool(
  bindings: Record<string, ToolBinding>,
  id: number,
  name: string,
  args: unknown,
): Promise<string> {
  try {
    const binding = Object.hasOwn(bindings, name) ? bindings[name] : undefined
    if (!binding) throw new Error(`Unknown tool: ${name}`)
    return encode({
      type: 'result',
      id,
      ok: true,
      value: await binding.execute(args),
    })
  } catch (error) {
    return encode({ type: 'result', id, ok: false, error: errorMessage(error) })
  }
}

/**
 * Code Mode isolate driver that runs every execution in its own single-use Node process. The process loads an
 * engine driver (QuickJS by default), runs the code, and is killed afterwards. It starts with an empty environment
 * (on Windows, Node adds a few system variables such as PATH and USERNAME), so it inherits no secrets. Tools keep
 * running in this process: the child can only name a tool and pass JSON.
 *
 * Create the driver once and keep it. It keeps a few executors warm, so call `close()` when the server shuts down.
 *
 * With the `linux` option each executor also gets its own uid. Without it, an executor shares your user id and
 * can read your process's environment and memory if the code gets out of its engine.
 */
export function createProcessIsolateDriver(
  config: ProcessIsolateDriverConfig = {},
): ProcessIsolateDriver {
  const defaultTimeout = validateTimeout(config.timeout ?? 30_000)
  const poolSize = validateCount('poolSize', config.poolSize ?? 1, 0)
  const maxConcurrent = validateCount(
    'maxConcurrent',
    config.maxConcurrent ?? 8,
    1,
  )
  const maxToolCalls = validateCount(
    'maxToolCalls',
    config.maxToolCalls ?? 1000,
    1,
  )
  const engine = config.engine ?? DEFAULT_ENGINE
  const executorPath = config.executorPath ?? DEFAULT_EXECUTOR
  const execArgv = config.execArgv ?? defaultExecArgv(executorPath, engine)
  const range = config.linux && checkLinuxIsolation(config.linux)
  // Two drivers that hand out the same uid would share it, and each reaper would kill the other's run.
  const releaseRange = range && claimUidRange(range.uidBase, range.uidCount)
  const uids = range && new UidPool(range.uidBase, range.uidCount)

  const idle: Array<Executor> = []
  /** Every execution in flight, so `close()` and `dispose()` can stop them. */
  const running = new Set<{
    owner: object
    stop: (name: string, message: string) => void
  }>()
  const reaping = new Set<Promise<void>>()
  /** Every `runProgram` that has not returned, so `close()` can wait until each one has retired its executor. */
  const inFlight = new Set<Promise<ExecutionResult>>()
  let live = 0
  let shutDown = false

  function start(): Executor {
    const uid = uids?.take()
    try {
      const node: Argv = [
        process.execPath,
        ...execArgv,
        executorPath,
        engine.module,
        engine.export ?? 'default',
        engine.options === undefined ? '' : JSON.stringify(engine.options),
      ]
      const [command, ...args] =
        uid === undefined ? node : launchArgv(uid, node)
      const child = spawn(command, args, {
        env: {}, // nothing from this process's environment reaches the executor
        cwd: uid === undefined ? tmpdir() : '/',
        stdio: ['pipe', 'pipe', 'pipe'],
        // Its own process group, so the kill reaches whatever the executor started.
        detached: process.platform !== 'win32',
        windowsHide: true,
      })
      // An idle executor must not keep this process alive.
      child.unref()
      for (const stream of [child.stdin, child.stdout, child.stderr]) {
        if (stream instanceof Socket) stream.unref()
      }
      child.stdin.on('error', () => {})
      child.stdout.on('error', () => {})
      child.stderr.on('error', () => {})

      let stderr = ''
      let stderrBytes = 0
      let outOfMemory = false
      child.stderr.on('data', (chunk: Buffer) => {
        stderrBytes += chunk.length
        const recent = stderr + chunk.toString('utf8')
        // V8 prints this before a long stack trace that would push it out of the tail.
        if (recent.includes('heap out of memory')) outOfMemory = true
        stderr = recent.slice(-STDERR_TAIL_CHARS)
        if (stderrBytes > MAX_STDERR_BYTES) child.stderr.destroy()
      })

      let hasClosed = false
      const closed = new Promise<void>((resolve) => {
        child.once('close', () => {
          hasClosed = true
          resolve()
        })
        child.once('error', () => {
          hasClosed = true
          resolve()
        })
      })
      const entry: Executor = {
        child,
        uid,
        ready: Promise.resolve(),
        closed,
        hasClosed: () => hasClosed,
        stderrTail: () => stderr,
        ranOutOfMemory: () => outOfMemory,
        send: (line) => {
          if (child.stdin.writable) child.stdin.write(line)
        },
        onMessage: () => {},
        onFault: () => {},
      }
      entry.ready = new Promise<void>((resolve, reject) => {
        entry.onMessage = (message) => {
          if (message.type !== 'ready') {
            throw new ProtocolError('the first message was not "ready"')
          }
          // Until this executor gets a program, it must stay silent.
          entry.onMessage = () => {
            throw new ProtocolError('an idle executor sent a message')
          }
          resolve()
        }
        entry.onFault = (error) => {
          kill(entry)
          reject(error)
        }
        child.once('close', (code, signal) => {
          const how = signal
            ? `was killed by ${signal}`
            : `exited with code ${code}`
          const tail = stderr.trim()
          reject(
            new Error(
              `The executor ${how} before it was ready.${tail ? ` ${tail}` : ''}`,
            ),
          )
        })
        child.once('error', reject)
      })
      entry.ready.catch(() => {}) // an idle executor that died is reported when it is used
      // A warm executor that hangs while it loads its engine must not hold a process and a uid forever.
      const startTimer = setTimeout(
        () => entry.onFault(new Error('The executor did not start in time.')),
        START_TIMEOUT_MS,
      )
      startTimer.unref()
      const clearStartTimer = (): void => clearTimeout(startTimer)
      entry.ready.then(clearStartTimer, clearStartTimer)

      let faulted = false
      const reader = new LineReader(
        (raw) => entry.onMessage(parseExecutorMessage(raw)),
        maxToolCalls + 8,
      )
      child.stdout.on('data', (chunk: Buffer) => {
        if (faulted) return
        try {
          reader.push(chunk)
        } catch (error) {
          faulted = true
          entry.onFault(
            error instanceof Error ? error : new Error(String(error)),
          )
        }
      })
      void closed.then(() => {
        const at = idle.indexOf(entry)
        if (at === -1) return // a run has it, and retires it
        idle.splice(at, 1)
        retire(entry) // gives its uid back after the cleanup
      })
      return entry
    } catch (error) {
      if (uid !== undefined) uids?.release(uid)
      throw error
    }
  }

  function kill(entry: Executor): void {
    const { child } = entry
    // Also after the executor exited: a process it started can still run in its group.
    if (child.pid !== undefined && process.platform !== 'win32') {
      try {
        process.kill(-child.pid, 'SIGKILL') // the whole process group
      } catch {
        // already gone
      }
    }
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL')
    }
  }

  /** Single use: the executor is killed after its execution, so nothing it holds reaches another execution. */
  function retire(entry: Executor): void {
    kill(entry)
    entry.child.stdin.destroy()
    entry.child.stdout.destroy()
    entry.child.stderr.destroy()
    const { uid } = entry
    if (uid === undefined) return
    // The executor is not tracked by the event loop, so nothing else keeps this process alive until the cleanup ends.
    const hold = setInterval(() => {}, 1000)
    const reaped: Promise<void> = entry.closed
      .then(() => reapUid(uid))
      .then((clean) => (clean ? uids?.release(uid) : uids?.retire(uid)))
      .catch(() => uids?.retire(uid))
      .finally(() => {
        clearInterval(hold)
        reaping.delete(reaped)
      })
    reaping.add(reaped)
  }

  function refill(): void {
    while (!shutDown && idle.length < poolSize) {
      try {
        idle.push(start())
      } catch {
        return // for example: no uid is free. The next execution reports it.
      }
    }
  }

  /** Run one program on `entry`. Resolves with the outcome. The caller retires the executor. */
  function converse(
    entry: Executor,
    owner: object,
    request: {
      bindings: Record<string, ToolBinding>
      code: string
      timeout: number
      memoryLimit: number
      signal: AbortSignal | undefined
    },
  ): Promise<ExecutionResult> {
    const { bindings, signal } = request
    return new Promise((resolve) => {
      let finished = false
      let calls = 0
      let runTimer: ReturnType<typeof setTimeout> | undefined
      let memoryTimer: ReturnType<typeof setInterval> | undefined
      const startTimer = setTimeout(
        () =>
          stop('ProcessExecutionError', 'The executor did not start in time.'),
        START_TIMEOUT_MS,
      )
      const finish = (result: ExecutionResult): void => {
        if (finished) return
        finished = true
        clearTimeout(startTimer)
        clearTimeout(runTimer)
        clearInterval(memoryTimer)
        signal?.removeEventListener('abort', onAbort)
        running.delete(handle)
        resolve(result)
      }
      const stop = (name: string, message: string): void =>
        finish(failure(name, message))
      const handle = { owner, stop }
      const onAbort = (): void => stop('AbortError', 'Execution was aborted.')
      running.add(handle)
      signal?.addEventListener('abort', onAbort, { once: true })
      entry.onFault = (error) => {
        kill(entry)
        stop(
          'ProcessExecutionError',
          `The executor broke the protocol: ${error.message}`,
        )
      }

      entry.ready.then(
        () => {
          clearTimeout(startTimer)
          if (finished) return
          if (entry.hasClosed()) {
            stop(
              'ProcessExecutionError',
              'The executor exited before it got the program.',
            )
            return
          }
          entry.child.once('close', (code, exitSignal) => {
            if (entry.ranOutOfMemory()) {
              stop('MemoryLimitError', 'The executor ran out of memory.')
              return
            }
            const how = exitSignal
              ? `was killed by ${exitSignal}`
              : `exited with code ${code}`
            stop(
              'ProcessExecutionError',
              `The executor ${how} before it returned a result.`,
            )
          })
          runTimer = setTimeout(
            () => stop('TimeoutError', 'Code execution timed out'),
            request.timeout + KILL_GRACE_MS,
          )
          const { pid } = entry.child
          if (process.platform === 'linux' && pid !== undefined) {
            const cap = request.memoryLimit + MEMORY_OVERHEAD_MB
            memoryTimer = setInterval(() => {
              const used = residentMb(pid)
              if (used !== undefined && used > cap) {
                stop(
                  'MemoryLimitError',
                  `The executor used ${Math.round(used)} MB. The memory limit is ${request.memoryLimit} MB.`,
                )
              }
            }, MEMORY_POLL_MS)
          }
          entry.onMessage = (message) => {
            if (finished) return
            if (message.type === 'done') {
              finish(message.result)
            } else if (message.type === 'call') {
              if (++calls > maxToolCalls) {
                stop(
                  'ToolCallLimitError',
                  `The code made more than ${maxToolCalls} tool calls.`,
                )
                return
              }
              void runTool(
                bindings,
                message.id,
                message.name,
                message.args,
              ).then((line) => {
                if (finished) return
                // An executor that stops reading must not make this process buffer every reply.
                if (entry.child.stdin.writableLength > MAX_MESSAGE_BYTES) {
                  stop(
                    'ProcessExecutionError',
                    'The executor stopped reading tool results.',
                  )
                  return
                }
                entry.send(line)
              })
            } else {
              throw new ProtocolError('the executor said "ready" twice')
            }
          }
          entry.send(
            encode({
              type: 'run',
              code: request.code,
              tools: Object.keys(bindings),
              timeout: request.timeout,
              memoryLimit: request.memoryLimit,
            }),
          )
        },
        (error: unknown) => stop('ProcessExecutionError', errorMessage(error)),
      )
    })
  }

  async function runProgram(
    owner: object,
    request: {
      bindings: Record<string, ToolBinding>
      code: string
      timeout: number
      memoryLimit: number
      signal: AbortSignal | undefined
    },
  ): Promise<ExecutionResult> {
    if (shutDown) return failure('DisposedError', 'The driver is closed.')
    if (request.signal?.aborted)
      return failure('AbortError', 'Execution was aborted.')
    if (live >= maxConcurrent) {
      return failure(
        'ExecutorBusyError',
        `${live} executions are already running (maxConcurrent is ${maxConcurrent}).`,
      )
    }
    let entry: Executor
    try {
      entry = idle.shift() ?? start()
    } catch (error) {
      return failure('ProcessExecutionError', errorMessage(error))
    }
    live++
    refill()
    try {
      return await converse(entry, owner, request)
    } finally {
      live--
      retire(entry)
    }
  }

  return {
    // Async so a bad per-context option rejects instead of throwing.
    async createContext(isolateConfig: IsolateConfig): Promise<IsolateContext> {
      const timeout = validateTimeout(isolateConfig.timeout ?? defaultTimeout)
      const memoryLimit = validateMemoryLimit(isolateConfig.memoryLimit ?? 128)
      const owner = {}
      let disposed = false
      return {
        async execute<T = unknown>(
          code: string,
          options?: { signal?: AbortSignal },
        ): Promise<ExecutionResult<T>> {
          if (disposed)
            return failure('DisposedError', 'Context has been disposed')
          const run = runProgram(owner, {
            bindings: isolateConfig.bindings,
            code,
            timeout,
            memoryLimit,
            signal: options?.signal,
          })
          inFlight.add(run)
          const forget = (): void => void inFlight.delete(run)
          run.then(forget, forget)
          return (await run) as ExecutionResult<T>
        },
        async dispose(): Promise<void> {
          disposed = true
          for (const run of [...running]) {
            if (run.owner === owner) {
              run.stop(
                'DisposedError',
                'Context was disposed during execution.',
              )
            }
          }
        },
      }
    },

    async close(): Promise<void> {
      shutDown = true
      for (const run of [...running])
        run.stop('DisposedError', 'The driver was closed.')
      for (const entry of idle.splice(0)) retire(entry)
      // A stopped run retires its executor when `runProgram` returns, so wait for that before the uid cleanups.
      await Promise.allSettled([...inFlight])
      await Promise.all([...reaping])
      releaseRange?.()
    },
  }
}
