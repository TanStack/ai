import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { createProcessIsolateDriver } from '../src/index'
import type { ExecutionResult, ToolBinding } from '@tanstack/ai-isolate'
import type {
  ProcessIsolateDriver,
  ProcessIsolateDriverConfig,
} from '../src/index'

// The executor is the part that runs generated code, so the host must stay safe even when the executor is fully
// controlled by an attacker. `fixtures/hostile-executor.mjs` is such an executor. It gets no Node permission flags
// here (`execArgv: []`), which is the worst case: it can use every Node API.

const executorPath = fileURLToPath(
  new URL('./fixtures/hostile-executor.mjs', import.meta.url),
)

const drivers: Array<ProcessIsolateDriver> = []
function hostile(
  engineModule = 'run',
  config: ProcessIsolateDriverConfig = {},
): ProcessIsolateDriver {
  const driver = createProcessIsolateDriver({
    executorPath,
    execArgv: [],
    poolSize: 0,
    engine: { module: engineModule },
    ...config,
  })
  drivers.push(driver)
  return driver
}
afterAll(() => Promise.all(drivers.map((driver) => driver.close())))
afterEach(() => vi.useRealTimers())

const ping = (calls: Array<unknown> = []): ToolBinding => ({
  name: 'ping',
  description: '',
  inputSchema: {},
  execute: async (args) => {
    calls.push(args)
    return 'pong'
  },
})

async function attack(
  driver: ProcessIsolateDriver,
  program: Record<string, unknown>,
  options: { timeout?: number; bindings?: Record<string, ToolBinding> } = {},
): Promise<ExecutionResult> {
  const context = await driver.createContext({
    bindings: options.bindings ?? { ping: ping() },
    timeout: options.timeout ?? 5000,
  })
  try {
    return await context.execute(JSON.stringify(program))
  } finally {
    await context.dispose()
  }
}

// The system adds these variables to every process it starts, whatever env the host passes. macOS adds
// __CF_USER_TEXT_ENCODING. On Windows, libuv copies these from the host into every child process.
const WINDOWS_SYSTEM_VARIABLES = new Set([
  'HOMEDRIVE',
  'HOMEPATH',
  'LOGONSERVER',
  'PATH',
  'SYSTEMDRIVE',
  'SYSTEMROOT',
  'TEMP',
  'USERDOMAIN',
  'USERNAME',
  'USERPROFILE',
  'WINDIR',
])
const isFromTheHost = (key: string): boolean =>
  key !== '__CF_USER_TEXT_ENCODING' &&
  !(
    process.platform === 'win32' &&
    WINDOWS_SYSTEM_VARIABLES.has(key.toUpperCase())
  )

const readPids = (file: string): Array<number> => {
  try {
    return readFileSync(file, 'utf8').split('\n').filter(Boolean).map(Number)
  } catch {
    return [] // no executor wrote its pid yet
  }
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const eventually = async (
  check: () => boolean,
  ms = 4000,
): Promise<boolean> => {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (check()) return true
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  return check()
}

describe('an executor that breaks the protocol', () => {
  it.each([
    'null',
    'string',
    'array',
    'number',
    'garbage',
    'empty-line',
    'unknown-type',
    'ready-again',
    'bad-call',
    'call-without-name',
    'call-float-id',
    'bad-result',
    'bad-result-flag',
    'huge-line',
    'big-message',
  ])(
    '%s: the run fails, the host survives, and the next run works',
    async (name) => {
      const driver = hostile()
      const before = process.memoryUsage().rss
      const started = performance.now()
      const result = await attack(driver, { do: name })
      expect(result.success).toBe(false)
      expect(result.error?.name).toBe('ProcessExecutionError')
      expect(result.error?.message).toMatch(/broke the protocol/)
      expect(performance.now() - started).toBeLessThan(10_000)
      // Nothing the executor sent made the host buffer much.
      expect(process.memoryUsage().rss - before).toBeLessThan(400 * 1024 * 1024)
      expect(await attack(driver, { do: 'ok' })).toMatchObject({
        success: true,
        value: 'fine',
      })
    },
  )

  it('flood: is stopped by the tool call limit, and the host survives', async () => {
    const driver = hostile()
    const result = await attack(driver, { do: 'flood' })
    expect(result.error?.name).toBe('ToolCallLimitError')
    expect(await attack(driver, { do: 'ok' })).toMatchObject({ success: true })
  })

  it('stops an executor that stops reading tool results, before the host buffers them all', async () => {
    const driver = hostile()
    const big = 'x'.repeat(1024 * 1024)
    const started = performance.now()
    // 200 replies of 1 MB each. Without the limit, the host buffers all of them and waits for the timeout.
    const result = await attack(
      driver,
      { do: 'stop-reading', count: 200 },
      {
        timeout: 20_000,
        bindings: {
          ping: { ...ping(), execute: async () => big },
        },
      },
    )
    expect(result.error?.name).toBe('ProcessExecutionError')
    expect(result.error?.message).toMatch(/stopped reading tool results/)
    expect(performance.now() - started).toBeLessThan(10_000)
    expect(await attack(driver, { do: 'ok' })).toMatchObject({ success: true })
  })

  it('cuts down an oversized error and oversized console output', async () => {
    const driver = hostile()
    const failed = await attack(driver, { do: 'huge-error' })
    expect(failed.error?.name.length).toBeLessThanOrEqual(256)
    expect(failed.error?.message.length).toBeLessThanOrEqual(64 * 1024)
    expect(failed.error?.stack?.length).toBeLessThanOrEqual(64 * 1024)
    const logged = await attack(driver, { do: 'huge-logs' })
    expect(
      logged.logs?.reduce((sum, line) => sum + line.length, 0),
    ).toBeLessThan(70 * 1024)
    const many = await attack(driver, { do: 'many-logs' })
    expect(many.success).toBe(true)
    expect(many.logs?.reduce((sum, line) => sum + line.length, 0)).toBeLessThan(
      70 * 1024,
    )
  })

  it('repairs an error with fields of the wrong type', async () => {
    const result = await attack(hostile(), { do: 'bad-error-fields' })
    expect(result).toEqual({
      success: false,
      error: { name: 'Error', message: 'Execution failed' },
      logs: [],
    })
  })

  it('keeps the first result when it sends two', async () => {
    const result = await attack(hostile(), { do: 'done-twice' })
    expect(result).toMatchObject({ success: true, value: 1 })
  })

  it('does not run a tool it asks for after it has sent its result', async () => {
    const calls: Array<unknown> = []
    const result = await attack(
      hostile(),
      { do: 'call-after-done' },
      { bindings: { ping: ping(calls) } },
    )
    expect(result.success).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(calls).toEqual([])
  })
})

describe('an executor that asks for tools', () => {
  it.each([
    '__proto__',
    'constructor',
    'toString',
    'hasOwnProperty',
    'nothing',
  ])('refuses the name %s', async (name) => {
    const calls: Array<unknown> = []
    const result = await attack(
      hostile(),
      { do: 'call', name },
      { bindings: { ping: ping(calls) } },
    )
    expect(result.value).toMatchObject({
      ok: false,
      error: `Unknown tool: ${name}`,
    })
    expect(calls).toEqual([])
  })

  it('runs a tool it names and gives each call its own answer', async () => {
    const calls: Array<unknown> = []
    // Later calls finish first, so the answers come back out of order.
    const echo: ToolBinding = {
      ...ping(),
      execute: async (args) => {
        calls.push(args)
        await new Promise((resolve) =>
          setTimeout(resolve, 100 - Number(args) * 5),
        )
        return { echoed: args }
      },
    }
    const result = await attack(
      hostile(),
      { do: 'call-parallel', count: 20 },
      { bindings: { ping: echo } },
    )
    expect(result.value).toEqual(
      Array.from({ length: 20 }, (_, i) => ({ echoed: i })),
    )
    expect(calls).toHaveLength(20)
  })

  it('stops it at the tool call limit', async () => {
    const calls: Array<unknown> = []
    const result = await attack(
      hostile('run', { maxToolCalls: 10 }),
      { do: 'calls', count: 100 },
      { bindings: { ping: ping(calls) } },
    )
    expect(result.error?.name).toBe('ToolCallLimitError')
    expect(calls).toHaveLength(10)
  })
})

describe('an executor that stops working', () => {
  it.each(['crash', 'exit-silently'])(
    '%s: reports that it exited',
    async (name) => {
      const driver = hostile()
      const result = await attack(driver, { do: name })
      expect(result.error?.name).toBe('ProcessExecutionError')
      expect(result.error?.message).toMatch(/before it returned a result/)
      expect(await attack(driver, { do: 'ok' })).toMatchObject({
        success: true,
      })
    },
  )

  it.each(['silent', 'spin', 'partial-line'])(
    '%s: kills it after the timeout',
    async (name) => {
      const started = performance.now()
      const result = await attack(hostile(), { do: name }, { timeout: 300 })
      expect(result.error?.name).toBe('TimeoutError')
      expect(performance.now() - started).toBeLessThan(4000)
    },
  )

  it('reports a V8 out-of-memory exit as a memory error', async () => {
    const driver = hostile('run', { execArgv: ['--max-old-space-size=32'] })
    const result = await attack(driver, { do: 'heap-oom' }, { timeout: 20_000 })
    expect(result.error?.name).toBe('MemoryLimitError')
  })

  it('survives an executor that floods stderr', async () => {
    const result = await attack(hostile(), { do: 'stderr-flood' })
    expect(typeof result.success).toBe('boolean')
  })
})

describe('an executor that fails to start', () => {
  it('shows the end of its stderr', async () => {
    const result = await attack(hostile('exit-before-ready'), { do: 'ok' })
    expect(result.error?.name).toBe('ProcessExecutionError')
    expect(result.error?.message).toMatch(
      /exited with code 3 before it was ready/,
    )
    expect(result.error?.message).toContain(
      'boom: the engine could not be loaded',
    )
  })

  it.each(['garbage-first', 'null-first', 'done-first'])(
    '%s: is killed for breaking the protocol',
    async (mode) => {
      const result = await attack(hostile(mode), { do: 'ok' })
      expect(result.error?.name).toBe('ProcessExecutionError')
      expect(result.error?.message).toMatch(/broke the protocol/)
    },
  )

  it('gives up on an executor that never says it is ready', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const running = attack(hostile('never-ready'), { do: 'ok' })
    await vi.advanceTimersByTimeAsync(10_001)
    const result = await running
    expect(result.error?.name).toBe('ProcessExecutionError')
    expect(result.error?.message).toMatch(/did not start in time/)
  })

  it('kills a warm executor that talks while idle', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'process-isolate-'))
    try {
      const pidFile = join(directory, 'pids')
      const driver = hostile('run', {
        poolSize: 1,
        engine: { module: 'chatter-after-ready', options: { pidFile } },
      })
      // The run takes the first executor. The driver then starts a warm one, which nobody borrows.
      await attack(driver, { do: 'ok' })
      expect(await eventually(() => readPids(pidFile).length >= 2)).toBe(true)
      const warm = readPids(pidFile)[1]!
      expect(await eventually(() => !alive(warm))).toBe(true)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('gives up on a warm executor that never says it is ready', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const directory = mkdtempSync(join(tmpdir(), 'process-isolate-'))
    try {
      const pidFile = join(directory, 'pids')
      const driver = hostile('run', {
        poolSize: 1,
        engine: { module: 'never-ready', options: { pidFile } },
      })
      // The run starts one executor and a warm one. Both never get ready.
      const running = attack(driver, { do: 'ok' })
      // vi.waitFor keeps real timers, so the two processes can start before the fake time jumps.
      await vi.waitFor(
        () => expect(readPids(pidFile).length).toBeGreaterThanOrEqual(2),
        { timeout: 5000 },
      )
      await vi.advanceTimersByTimeAsync(10_001)
      await running
      vi.useRealTimers()
      const pids = readPids(pidFile)
      expect(await eventually(() => pids.every((pid) => !alive(pid)))).toBe(
        true,
      )
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('reports a missing executable', async () => {
    const result = await attack(
      hostile('run', { executorPath: '/no/such/executor.mjs' }),
      { do: 'ok' },
    )
    expect(result.success).toBe(false)
    expect(result.error?.name).toBe('ProcessExecutionError')
  })
})

describe('what the executor can reach', () => {
  // A file outside everything the executor may read, the same on every system.
  let directory: string
  let file: string
  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), 'process-isolate-'))
    file = join(directory, 'private.txt')
    writeFileSync(file, 'private')
  })
  afterAll(() => rmSync(directory, { recursive: true, force: true }))

  it('starts with an empty environment, and can read and write nothing it was not given', async () => {
    process.env.PROCESS_ISOLATE_TEST_SECRET = 'do-not-leak'
    try {
      // The default Node flags: the permission model is on.
      const driver = createProcessIsolateDriver({
        executorPath,
        poolSize: 0,
        engine: { module: 'run' },
      })
      drivers.push(driver)
      const result = await attack(driver, { do: 'sandbox', file })
      expect(result.success).toBe(true)
      const seen = result.value as Record<string, any>
      expect(seen.envKeys.filter(isFromTheHost)).toEqual([])
      expect(seen.readOwnFile).toBe(true)
      expect(seen.readOther).toMatchObject({
        ok: false,
        code: 'ERR_ACCESS_DENIED',
      })
      expect(seen.write).toMatchObject({ ok: false, code: 'ERR_ACCESS_DENIED' })
      expect(seen.spawn).toMatchObject({ ok: false, code: 'ERR_ACCESS_DENIED' })
      // --max-old-space-size=128 plus the young generation. The default limit is a few GB.
      expect(seen.heapLimitMb).toBeGreaterThan(100)
      expect(seen.heapLimitMb).toBeLessThan(400)
    } finally {
      delete process.env.PROCESS_ISOLATE_TEST_SECRET
    }
  })

  it('without the permission flags it can use Node, but its environment is still empty', async () => {
    const result = await attack(hostile(), { do: 'sandbox', file })
    const seen = result.value as Record<string, any>
    expect(seen.envKeys.filter(isFromTheHost)).toEqual([])
    expect(seen.readOther).toEqual({ ok: true, value: 'private' })
  })
})

describe('process lifetime', () => {
  it('runs every execution in a new process and kills it afterwards', async () => {
    const driver = hostile()
    const first = (await attack(driver, { do: 'pid' })).value as number
    const second = (await attack(driver, { do: 'pid' })).value as number
    expect(first).not.toBe(second)
    expect(await eventually(() => !alive(first))).toBe(true)
    expect(await eventually(() => !alive(second))).toBe(true)
  })

  it('kills the warm executors when it closes', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'process-isolate-'))
    try {
      const pidFile = join(directory, 'pids')
      const driver = hostile('run', {
        poolSize: 2,
        engine: { module: 'run', options: { pidFile } },
      })
      await attack(driver, { do: 'ok' }) // starts one for the run and two warm ones
      expect(await eventually(() => readPids(pidFile).length >= 3)).toBe(true)
      const pids = readPids(pidFile)
      await driver.close()
      expect(await eventually(() => pids.every((pid) => !alive(pid)))).toBe(
        true,
      )
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('keeps the warm pool full', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'process-isolate-'))
    try {
      const pidFile = join(directory, 'pids')
      const driver = hostile('run', {
        poolSize: 1,
        engine: { module: 'run', options: { pidFile } },
      })
      await attack(driver, { do: 'ok' })
      await attack(driver, { do: 'ok' })
      // Run 1 starts one and a warm one. Run 2 takes the warm one and starts another to replace it.
      expect(await eventually(() => readPids(pidFile).length >= 3)).toBe(true)
      expect(readPids(pidFile)).toHaveLength(3)
      await driver.close()
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
})
