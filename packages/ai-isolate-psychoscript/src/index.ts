import { Host, Runtime } from 'psychoscript'
import type {
  ExecutionResult,
  IsolateDriver,
  ToolBinding,
} from '@tanstack/ai-isolate'

export interface PsychoScriptIsolateDriverConfig {
  /** Required acknowledgement. PsychoScript shares the host heap and ignores memoryLimit. */
  allowUnboundedMemory: true
  /** Upper bound in milliseconds, even when Code Mode supplies a longer timeout. */
  timeout?: number
  /** Combined result and console budget per execution. Defaults to 1 MB. */
  maxOutputBytes?: number
  /** Maximum calls across all bindings per execution. Defaults to 100. */
  maxToolCalls?: number
}

function positiveInteger(name: string, value: number) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(name + ' must be a positive safe integer')
  }
  return value
}

function failure(name: string, message: string, logs: Array<string> = []) {
  return { success: false, error: { name, message }, logs }
}

function createGlobals(
  entries: Array<[string, ToolBinding]>,
  signal: AbortSignal,
  maxToolCalls: number,
) {
  let remaining = maxToolCalls
  return Object.fromEntries(
    entries.map(([name, binding]) => [
      name,
      Host.fn(
        async ([input], call) => {
          signal.throwIfAborted()
          call.signal.throwIfAborted()
          if (remaining-- <= 0) throw new Error('Tool call limit exceeded')
          let args: unknown
          try {
            args = JSON.parse(JSON.stringify(input ?? {}))
          } catch {
            throw new Error('Tool arguments must be JSON')
          }
          try {
            const result = await binding.execute(args)
            // Host.fn can return callable capabilities. Only expose JSON data.
            return result === undefined
              ? undefined
              : JSON.parse(JSON.stringify(result))
          } catch (error) {
            if (
              error instanceof Error &&
              (error.message.startsWith('Input validation failed') ||
                error.message.startsWith('Output validation failed'))
            ) {
              throw error
            }
            throw new Error('Tool execution failed')
          }
        },
        { type: 'async' },
      ),
    ]),
  )
}

/** Experimental in-process interpreter. Use process isolation for hostile workloads. */
export function createPsychoScriptIsolateDriver(
  config: PsychoScriptIsolateDriverConfig,
): IsolateDriver {
  if (config?.allowUnboundedMemory !== true) {
    throw new Error(
      'PsychoScript cannot enforce memoryLimit. Set allowUnboundedMemory to true to opt in.',
    )
  }
  const maxOutputBytes = positiveInteger(
    'maxOutputBytes',
    config.maxOutputBytes ?? 1_000_000,
  )
  const maxToolCalls = positiveInteger(
    'maxToolCalls',
    config.maxToolCalls ?? 100,
  )
  const timeout = positiveInteger('timeout', config.timeout ?? 30_000)

  return {
    async createContext({ bindings, timeout: requested = timeout }) {
      const timeoutMs = Math.min(timeout, positiveInteger('timeout', requested))
      const disposed = new AbortController()
      const entries = Object.entries(bindings)
      return {
        async execute<T>(
          code: string,
          options?: { signal?: AbortSignal },
        ): Promise<ExecutionResult<T>> {
          if (disposed.signal.aborted)
            return failure('DisposedError', 'Context disposed')
          const signal = options?.signal
            ? AbortSignal.any([disposed.signal, options.signal])
            : disposed.signal
          if (signal.aborted) return failure('AbortError', 'Execution aborted')
          const runtime = Runtime.make({
            limits: { timeoutMs, maxOutputBytes },
            globals: () => createGlobals(entries, signal, maxToolCalls),
          })

          try {
            const result = await runtime.execute(code, { signal })
            // A truncated result can change type or lose fields. Never pass it on.
            if (result.truncated)
              return failure('OutputLimitError', 'Output limit exceeded')
            const logs = (result.logs ?? []).map((line) =>
              line
                .replace(/^\[warn\] /, 'WARN: ')
                .replace(/^\[error\] /, 'ERROR: '),
            )
            if (!result.ok) {
              const { kind, message } = result.error
              // The interpreter excludes diagnostics from its output budget.
              if (new TextEncoder().encode(message).length > maxOutputBytes) {
                return failure('OutputLimitError', 'Output limit exceeded')
              }
              return failure(
                kind === 'TimeoutExceeded' ? 'TimeoutError' : kind,
                message,
                logs,
              )
            }
            return { success: true, value: result.value as T, logs }
          } catch {
            return signal.aborted
              ? failure('AbortError', 'Execution aborted')
              : failure('RuntimeError', 'PsychoScript execution failed')
          }
        },
        async dispose() {
          disposed.abort()
        },
      }
    },
  }
}
