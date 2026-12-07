/**
 * The program each child process runs. It loads the engine driver, tells the host it is ready, runs exactly one
 * program, and exits. The host talks to it in JSON lines on stdin and stdout (see protocol.ts).
 *
 * The engine only ever sees tool names. A tool call becomes a message to the host, and the host runs the tool, so
 * tool code and its credentials never enter this process. The host trusts nothing this process sends back.
 *
 * This file imports nothing from the package, so Node can run it as it is when the package is used from source.
 */
import { createInterface } from 'node:readline'
import type { IsolateDriver, ToolBinding } from '@tanstack/ai-isolate'

const [engineModule, engineExport, engineOptions] = process.argv.slice(2)

// The host is trusted, so its messages are read without checks.
interface RunMessage {
  type: 'run'
  code: string
  tools: Array<string>
  timeout: number
  memoryLimit: number
}
interface ResultMessage {
  type: 'result'
  id: number
  ok: boolean
  value?: unknown
  error?: string
}

const send = (message: unknown, flushed?: () => void): void => {
  process.stdout.write(`${JSON.stringify(message)}\n`, flushed)
}

async function main(): Promise<void> {
  if (!engineModule || !engineExport || engineOptions === undefined) {
    throw new Error(
      'usage: executor <engine module> <engine export> <engine options as JSON>',
    )
  }
  const loaded: Record<string, unknown> = await import(
    /* @vite-ignore */ engineModule
  )
  const create = loaded[engineExport]
  if (typeof create !== 'function') {
    throw new Error(`${engineModule} has no function named ${engineExport}`)
  }
  // An empty argument stands for "no options", which JSON cannot say.
  const driver = create(
    engineOptions === '' ? undefined : JSON.parse(engineOptions),
  ) as IsolateDriver
  // Load the engine now, while this process waits in the pool, so the first execution does not pay for it.
  await (await driver.createContext({ bindings: {} })).dispose()

  const pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >()
  let nextId = 0
  let started = false

  const callHost = (name: string, args: unknown): Promise<unknown> =>
    new Promise((resolve, reject) => {
      const id = nextId++
      pending.set(id, { resolve, reject })
      send({ type: 'call', id, name, args })
    })

  const run = async (message: RunMessage): Promise<void> => {
    let result: unknown
    try {
      const bindings: Record<string, ToolBinding> = {}
      for (const name of message.tools) {
        bindings[name] = {
          name,
          description: '',
          inputSchema: {},
          execute: (args) => callHost(name, args),
        }
      }
      const context = await driver.createContext({
        bindings,
        timeout: message.timeout,
        memoryLimit: message.memoryLimit,
      })
      try {
        result = await context.execute(message.code)
      } finally {
        await context.dispose().catch(() => {}) // the result counts, not a failed cleanup
      }
      JSON.stringify(result) // a result the host cannot read is an error here, not a crash in `send`
    } catch (error) {
      result = {
        success: false,
        error: {
          name: error instanceof Error ? error.name : 'Error',
          message: error instanceof Error ? error.message : String(error),
        },
      }
    }
    // One execution per process: exit once the result is flushed.
    send({ type: 'done', result }, () => process.exit(0))
  }

  process.stdin.on('error', () => process.exit(0))
  process.stdout.on('error', () => process.exit(0))
  const lines = createInterface({ input: process.stdin })
  lines.on('close', () => process.exit(0)) // the host is gone: never linger
  lines.on('line', (line) => {
    const message = JSON.parse(line) as RunMessage | ResultMessage
    if (message.type === 'result') {
      const call = pending.get(message.id)
      if (!call) return
      pending.delete(message.id)
      if (message.ok) call.resolve(message.value)
      else call.reject(new Error(message.error ?? 'The tool failed.'))
    } else if (message.type === 'run' && !started) {
      started = true
      void run(message)
    }
  })
  send({ type: 'ready' })
}

main().catch((error: unknown) => {
  // The host shows the end of stderr when the executor fails to start.
  const message =
    error instanceof Error ? (error.stack ?? error.message) : String(error)
  process.stderr.write(`${message}\n`, () => process.exit(1))
})
