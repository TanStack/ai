import type { IsolateDriver } from '@tanstack/ai-isolate'
import type { LinuxIsolation } from './linux'

/** The driver that runs the code inside each child process. */
export interface ProcessEngine {
  /**
   * The module that creates the driver. A function cannot cross a process boundary, so the child process imports
   * the module itself. A package name is resolved from this package. Use a `file:` URL for anything else.
   */
  module: string
  /** The export that creates the driver (default: `default`). */
  export?: string
  /** The argument for that export. It must be JSON, because it is passed to the child process as text. */
  options?: unknown
}

export interface ProcessIsolateDriverConfig {
  /**
   * The driver that runs the code inside each child process (default: `createQuickJSIsolateDriver` from
   * `@tanstack/ai-isolate-quickjs`).
   */
  engine?: ProcessEngine

  /**
   * Default execution timeout in milliseconds, tool calls included (default: 30000). A per-context `timeout`
   * overrides it.
   */
  timeout?: number

  /**
   * Executors started ahead of time, so an execution does not wait for a process to start (default: 1).
   * Each one runs a single execution and is then replaced.
   */
  poolSize?: number

  /**
   * The most executions that run at once (default: 8). Another execution gets an `ExecutorBusyError` result
   * until one finishes.
   */
  maxConcurrent?: number

  /**
   * The most tool calls one execution can make (default: 1000). The execution stops with a `ToolCallLimitError`
   * at the next call.
   */
  maxToolCalls?: number

  /**
   * Run every executor under its own uid. Linux only. The host process needs the CAP_SETUID, CAP_SETGID and
   * CAP_KILL capabilities, and `setpriv`, `choom`, `prlimit` and `nice` must be installed.
   */
  linux?: LinuxIsolation

  /**
   * Node flags for the child process. The default turns on the permission model (read access to the executor and
   * to the engine with its dependencies, and nothing else) and caps the V8 heap at 128 MB. The permission model is a
   * second line of defence, not a security boundary.
   *
   * This array replaces the default flags. It does not add to them. To keep the permission model, include
   * `--permission` and the `--allow-fs-read` flags yourself.
   */
  execArgv?: Array<string>

  /** Path of the program each child process runs. Only needed for a custom executor. */
  executorPath?: string
}

export interface ProcessIsolateDriver extends IsolateDriver {
  /** Stop running executions and the warm executors. Call it when the server shuts down. */
  close: () => Promise<void>
}
