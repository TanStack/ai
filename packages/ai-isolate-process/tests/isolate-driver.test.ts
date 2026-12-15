import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { createProcessIsolateDriver } from '../src/index'
import type { ExecutionResult, ToolBinding } from '@tanstack/ai-isolate'
import type {
  ProcessIsolateDriver,
  ProcessIsolateDriverConfig,
} from '../src/index'

// These tests run the real executor with the real QuickJS engine, in real child processes.

const drivers: Array<ProcessIsolateDriver> = []
function makeDriver(
  config: ProcessIsolateDriverConfig = {},
): ProcessIsolateDriver {
  const driver = createProcessIsolateDriver(config)
  drivers.push(driver)
  return driver
}
afterAll(() => Promise.all(drivers.map((driver) => driver.close())))

const tool = (execute: ToolBinding['execute']): ToolBinding => ({
  name: 'tool',
  description: '',
  inputSchema: {},
  execute,
})

async function run(
  driver: ProcessIsolateDriver,
  code: string,
  options: {
    bindings?: Record<string, ToolBinding>
    timeout?: number
    memoryLimit?: number
    signal?: AbortSignal
  } = {},
): Promise<ExecutionResult> {
  const context = await driver.createContext({
    bindings: options.bindings ?? {},
    timeout: options.timeout ?? 10_000,
    ...(options.memoryLimit !== undefined && {
      memoryLimit: options.memoryLimit,
    }),
  })
  try {
    return await context.execute(
      code,
      options.signal ? { signal: options.signal } : undefined,
    )
  } finally {
    await context.dispose()
  }
}

describe('running code', () => {
  const driver = makeDriver()

  it('returns the value of the program and its console output', async () => {
    const result = await run(
      driver,
      `console.log('hello'); console.warn('careful'); return { answer: 6 * 7 }`,
    )
    expect(result).toMatchObject({ success: true, value: { answer: 42 } })
    expect(result.logs).toEqual(['hello', 'WARN: careful'])
  })

  it('reports an error thrown by the program', async () => {
    const result = await run(driver, `throw new TypeError('bad input')`)
    expect(result.success).toBe(false)
    expect(result.error).toMatchObject({
      name: 'TypeError',
      message: 'bad input',
    })
  })

  it('supports top-level await', async () => {
    const result = await run(
      driver,
      `await Promise.resolve(); return 'after await'`,
    )
    expect(result).toMatchObject({ success: true, value: 'after await' })
  })

  it('runs every execution in a new process, so nothing carries over', async () => {
    await run(
      driver,
      `globalThis.carried = 'yes'; Object.prototype.polluted = 'yes'; return 1`,
    )
    const result = await run(
      driver,
      `return [typeof globalThis.carried, typeof ({}).polluted]`,
    )
    expect(result.value).toEqual(['undefined', 'undefined'])
  })

  it('does not pollute the host', async () => {
    await run(driver, `Object.prototype.leakedToHost = 'yes'; return 1`)
    expect(
      (Object.prototype as Record<string, unknown>).leakedToHost,
    ).toBeUndefined()
  })
})

describe('tools', () => {
  const driver = makeDriver()

  it('runs a tool in this process and returns its result to the program', async () => {
    const seen: Array<unknown> = []
    const result = await run(driver, `return await add({ a: 1, b: 2 })`, {
      bindings: {
        add: tool(async (args) => {
          seen.push(args)
          const { a, b } = args as { a: number; b: number }
          return a + b
        }),
      },
    })
    expect(result).toMatchObject({ success: true, value: 3 })
    expect(seen).toEqual([{ a: 1, b: 2 }])
  })

  it('answers tool calls that run at the same time', async () => {
    const result = await run(
      driver,
      `return await Promise.all([1, 2, 3, 4].map((n) => slow({ n })))`,
      {
        bindings: {
          slow: tool(async (args) => {
            await new Promise((r) =>
              setTimeout(r, 40 - (args as { n: number }).n * 5),
            )
            return (args as { n: number }).n * 10
          }),
        },
      },
    )
    expect(result.value).toEqual([10, 20, 30, 40])
  })

  it('lets the program catch a tool error', async () => {
    const result = await run(
      driver,
      `try { await fail({}) } catch (error) { return 'caught: ' + error.message }`,
      {
        bindings: {
          fail: tool(async () => {
            throw new Error('the tool failed')
          }),
        },
      },
    )
    expect(result.value).toBe('caught: the tool failed')
  })

  it('answers a tool that rejects with a value that has no string form', async () => {
    const result = await run(
      driver,
      `try { await fail({}) } catch (error) { return 'caught: ' + error.message }`,
      {
        bindings: {
          fail: tool(() => Promise.reject(Object.create(null))),
        },
      },
    )
    expect(result.value).toBe('caught: Unknown error')
  })

  it('fails the run when the program does not catch a tool error', async () => {
    const result = await run(driver, `await fail({})`, {
      bindings: {
        fail: tool(async () => {
          throw new Error('the tool failed')
        }),
      },
    })
    expect(result.success).toBe(false)
    expect(result.error?.message).toContain('the tool failed')
  })

  it('tells the program when a tool result cannot be sent', async () => {
    const result = await run(
      driver,
      `try { await big({}) } catch (error) { return error.message }`,
      {
        bindings: { big: tool(async () => 10n) },
      },
    )
    expect(result.success).toBe(true)
    expect(String(result.value)).toMatch(/BigInt/)
  })

  it('stops a program that makes more tool calls than allowed', async () => {
    const limited = makeDriver({ maxToolCalls: 5 })
    let called = 0
    const result = await run(
      limited,
      `for (let i = 0; i < 50; i++) { await ping({}) } return 'done'`,
      {
        bindings: {
          ping: tool(async () => {
            called++
            return 'pong'
          }),
        },
      },
    )
    expect(result.error?.name).toBe('ToolCallLimitError')
    expect(called).toBe(5)
  })
})

describe('stopping code', () => {
  const driver = makeDriver()

  it('stops an endless loop at the timeout and keeps the host responsive', async () => {
    const gaps: Array<number> = []
    let last = performance.now()
    const heartbeat = setInterval(() => {
      const now = performance.now()
      gaps.push(now - last)
      last = now
    }, 20)
    const started = performance.now()
    let result: ExecutionResult
    try {
      result = await run(driver, `while (true) {}`, { timeout: 300 })
    } finally {
      clearInterval(heartbeat)
    }
    const elapsed = performance.now() - started
    // The time from the last tick to the end counts too, so a host that was blocked all along cannot pass.
    gaps.push(performance.now() - last)
    expect(result.success).toBe(false)
    expect(result.error?.name).toBe('TimeoutError')
    expect(elapsed).toBeLessThan(3000)
    expect(gaps.length).toBeGreaterThan(1) // the heartbeat fired while the code ran
    expect(Math.max(...gaps)).toBeLessThan(400)
  })

  // The engine cannot interrupt these. Only the host killing the process stops them.
  it.each([
    [
      'a BigInt computation',
      `let x = (1n << 400000n) - 1n; let y = (1n << 200000n) + 12345n; let s = 0n; for (let i = 0; i < 100000; i++) { s += (x * x + BigInt(i)) / y } return s.toString().length`,
    ],
    [
      'a catastrophic regular expression',
      `return /^(a+)+$/.test('a'.repeat(40) + 'b')`,
    ],
  ])('kills the process that runs %s', async (_name, code) => {
    const started = performance.now()
    const result = await run(driver, code, { timeout: 300 })
    const elapsed = performance.now() - started
    expect(result.success).toBe(false)
    expect(result.error?.name).toBe('TimeoutError')
    expect(elapsed).toBeLessThan(4000)
  })

  it('ends a program that eats memory', async () => {
    const result = await run(
      driver,
      `const a = []; while (true) { a.push('x'.repeat(1000000) + a.length) }`,
      {
        timeout: 5000,
        memoryLimit: 32,
      },
    )
    expect(result.success).toBe(false)
    expect([
      'MemoryLimitError',
      'TimeoutError',
      'ProcessExecutionError',
    ]).toContain(result.error?.name)
  })

  // QuickJS WASM does not count every allocation against its limit. This loop grows to about 2 GB under QuickJS alone.
  it.skipIf(process.platform !== 'linux')(
    'stops a program that gets around the memory limit of the engine',
    async () => {
      const started = performance.now()
      const result = await run(
        driver,
        `const a = []; while (true) { a.push('x'.repeat(1000000) + a.length) }`,
        { timeout: 20_000, memoryLimit: 32 },
      )
      expect(result.error?.name).toBe('MemoryLimitError')
      expect(performance.now() - started).toBeLessThan(8000)
    },
  )

  it('ends a program that recurses without end', async () => {
    const result = await run(
      driver,
      `function f(n) { return f(n + 1) + 1 } return f(0)`,
      { timeout: 5000 },
    )
    expect(result.success).toBe(false)
  })

  it('stops when the signal aborts', async () => {
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 150)
    const started = performance.now()
    const result = await run(driver, `while (true) {}`, {
      timeout: 20_000,
      signal: controller.signal,
    })
    expect(result.error?.name).toBe('AbortError')
    expect(performance.now() - started).toBeLessThan(3000)
  })

  it('does not start when the signal is already aborted', async () => {
    const result = await run(driver, `return 1`, {
      signal: AbortSignal.abort(),
    })
    expect(result.error?.name).toBe('AbortError')
  })

  it('stops a running program when the context is disposed', async () => {
    const context = await driver.createContext({
      bindings: {},
      timeout: 20_000,
    })
    const running = context.execute(`while (true) {}`)
    setTimeout(() => void context.dispose(), 150)
    const result = await running
    expect(result.error?.name).toBe('DisposedError')
    expect((await context.execute('return 1')).error?.name).toBe(
      'DisposedError',
    )
  })

  it('does not run a tool after the run has ended', async () => {
    let calls = 0
    const result = await run(
      driver,
      `await slow({}); await after({}); return 'done'`,
      {
        timeout: 300,
        bindings: {
          slow: tool(() => new Promise((resolve) => setTimeout(resolve, 2000))),
          after: tool(async () => {
            calls++
          }),
        },
      },
    )
    expect(result.error?.name).toBe('TimeoutError')
    await new Promise((resolve) => setTimeout(resolve, 2300))
    expect(calls).toBe(0)
  })
})

describe('the sandbox of the engine', () => {
  const driver = makeDriver()

  it.each([
    ['process', `return typeof process`],
    ['require', `return typeof require`],
    ['fetch', `return typeof fetch`],
    [
      'a dynamic import of a Node module',
      `try { await import('node:fs'); return 'imported' } catch { return 'blocked' }`,
    ],
    [
      'the Function constructor',
      `try { return typeof (function () {}).constructor('return process')() } catch { return 'blocked' }`,
    ],
  ])('gives the program no access to %s', async (_name, code) => {
    const result = await run(driver, code)
    expect(result.success).toBe(true)
    expect(['undefined', 'blocked']).toContain(result.value)
  })
})

describe('limits and options', () => {
  it('refuses an execution when too many are running', async () => {
    const driver = makeDriver({ maxConcurrent: 2, poolSize: 0 })
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const bindings = { wait: tool(() => gate) }
    // An execution counts as running from the moment it starts, so the third one is refused at once.
    const results = Promise.all(
      [1, 2, 3].map(() =>
        run(driver, `await wait({}); return 1`, { bindings }),
      ),
    )
    release()
    const outcomes = await results
    expect(outcomes.filter((r) => r.success)).toHaveLength(2)
    expect(outcomes.find((r) => !r.success)?.error?.name).toBe(
      'ExecutorBusyError',
    )
  })

  it('accepts new executions after the running ones finish', async () => {
    const driver = makeDriver({ maxConcurrent: 1 })
    expect((await run(driver, `return 1`)).success).toBe(true)
    expect((await run(driver, `return 2`)).success).toBe(true)
  })

  it('names the module that could not be loaded', async () => {
    const driver = makeDriver({
      poolSize: 0,
      engine: { module: 'no-such-engine-package' },
    })
    const result = await run(driver, `return 1`)
    expect(result.success).toBe(false)
    expect(result.error?.name).toBe('ProcessExecutionError')
    expect(result.error?.message).toContain('no-such-engine-package')
  })

  it('names the export that is missing', async () => {
    const driver = makeDriver({
      poolSize: 0,
      engine: {
        module: '@tanstack/ai-isolate-quickjs',
        export: 'noSuchExport',
      },
    })
    const result = await run(driver, `return 1`)
    expect(result.error?.message).toContain('noSuchExport')
  })

  it('runs another engine, given as a file URL, with its options and the tools', async () => {
    const driver = makeDriver({
      poolSize: 0,
      engine: {
        module: pathToFileURL(
          fileURLToPath(new URL('./fixtures/echo-engine.mjs', import.meta.url)),
        ).href,
        export: 'createEngine',
        options: { answer: 42 },
      },
    })
    const result = await run(driver, `any code`, {
      timeout: 4000,
      memoryLimit: 48,
      bindings: { hello: tool(async (args) => ({ you: args })) },
    })
    expect(result.value).toEqual({
      options: { answer: 42 },
      code: 'any code',
      names: ['hello'],
      timeout: 4000,
      memoryLimit: 48,
      results: { hello: { you: { from: 'echo-engine' } } },
    })
  })

  it('gives an engine with no options an undefined argument', async () => {
    const driver = makeDriver({
      poolSize: 0,
      engine: {
        module: pathToFileURL(
          fileURLToPath(new URL('./fixtures/echo-engine.mjs', import.meta.url)),
        ).href,
        export: 'createEngine',
      },
    })
    const result = await run(driver, `x`)
    expect((result.value as { options: unknown }).options).toBeUndefined()
  })

  it.each([
    ['poolSize', { poolSize: -1 }],
    ['poolSize', { poolSize: 1.5 }],
    ['maxConcurrent', { maxConcurrent: 0 }],
    ['maxToolCalls', { maxToolCalls: 0 }],
    ['timeout', { timeout: 0 }],
    // Node would fire the timer of a longer timeout after 1 ms.
    ['timeout', { timeout: 2 ** 31 - 1 }],
  ])('rejects a bad %s', (_name, config) => {
    expect(() => createProcessIsolateDriver(config)).toThrow()
  })

  it('rejects a bad timeout or memory limit for a context', async () => {
    const driver = makeDriver({ poolSize: 0 })
    await expect(
      driver.createContext({ bindings: {}, timeout: 0 }),
    ).rejects.toThrow(/timeout/)
    await expect(
      driver.createContext({ bindings: {}, memoryLimit: 1.5 }),
    ).rejects.toThrow(/memoryLimit/)
  })

  it('refuses the linux option outside Linux', () => {
    if (process.platform === 'linux') return
    expect(() =>
      createProcessIsolateDriver({ linux: { uidBase: 200000 } }),
    ).toThrow(/needs Linux/)
  })
})

describe('closing', () => {
  it('refuses new executions after close()', async () => {
    const driver = createProcessIsolateDriver()
    await driver.close()
    const result = await run(driver, `return 1`)
    expect(result.error?.name).toBe('DisposedError')
  })

  it('stops what is running', async () => {
    const driver = createProcessIsolateDriver()
    const running = run(driver, `while (true) {}`, { timeout: 20_000 })
    await new Promise((resolve) => setTimeout(resolve, 500))
    await driver.close()
    expect((await running).error?.name).toBe('DisposedError')
  })
})
