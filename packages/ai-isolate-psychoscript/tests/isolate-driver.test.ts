import { expect, it, vi } from 'vitest'
import { createPsychoScriptIsolateDriver } from '../src'

const driver = createPsychoScriptIsolateDriver({ allowUnboundedMemory: true })
function bindings(execute: (input: unknown) => Promise<unknown>) {
  return {
    lookup: { name: 'lookup', description: '', inputSchema: {}, execute },
  }
}

it('requires the memory acknowledgement and finite positive budgets', async () => {
  // @ts-expect-error JavaScript callers must also opt in
  expect(() => createPsychoScriptIsolateDriver({})).toThrow(/memoryLimit/)
  for (const value of [NaN, Infinity, 0, -2, 0.5]) {
    expect(() =>
      createPsychoScriptIsolateDriver({
        allowUnboundedMemory: true,
        maxToolCalls: value,
      }),
    ).toThrow()
    await expect(
      driver.createContext({ bindings: {}, timeout: value }),
    ).rejects.toThrow()
  }
})

it('isolates runs and provides no ambient I/O or module loader for host files', async () => {
  const ctx = await driver.createContext({ bindings: {} })
  await ctx.execute('const secret = 3')
  expect(
    await ctx.execute(
      'return [typeof secret, typeof process, typeof fetch, typeof setTimeout, typeof lookup]',
    ),
  ).toMatchObject({
    success: true,
    value: Array(5).fill('undefined'),
  })
  for (const code of ['return require("node:fs")', 'eval("1")', 'const = 1']) {
    expect(await ctx.execute(code)).toMatchObject({ success: false })
  }
})

it('passes data without granting functions and hides host failures', async () => {
  const data = { count: 1, privileged: vi.fn() }
  const ctx = await driver.createContext({
    bindings: bindings(async (input) => {
      if (!input) throw new Error('private host detail')
      return data
    }),
  })
  expect(
    await ctx.execute(
      'const x = await lookup(true); x.count++; return [x.count, typeof x.privileged]',
    ),
  ).toMatchObject({ value: [2, 'undefined'] })
  expect(data.count).toBe(1)
  const result = await ctx.execute(
    'try { await lookup(false) } catch (e) { return e.message }',
  )
  expect(result.value).toBe('Tool execution failed')
})

it('sends JSON arguments and keeps validation errors', async () => {
  const seen: Array<unknown> = []
  const ctx = await driver.createContext({
    bindings: bindings(async (input) => {
      seen.push(input)
      if (input && typeof input === 'object' && 'invalid' in input) {
        throw new Error('Input validation failed for tool lookup: missing n')
      }
      if (input && typeof input === 'object' && 'badOutput' in input) {
        throw new Error('Output validation failed for tool lookup: bad')
      }
      return input
    }),
  })
  expect(await ctx.execute('return await lookup()')).toMatchObject({
    value: {},
  })
  expect(seen[0]).toEqual({})
  expect(
    await ctx.execute('return await lookup(new Map([["a", 1]]))'),
  ).toMatchObject({ value: {} })
  expect(seen[1]).toEqual({})
  expect(seen[1]).not.toBeInstanceOf(Map)
  expect(
    await ctx.execute(
      'try { await lookup({ invalid: true }) } catch (e) { return e.message }',
    ),
  ).toMatchObject({
    value: 'Input validation failed for tool lookup: missing n',
  })
  expect(
    await ctx.execute(
      'try { await lookup({ badOutput: true }) } catch (e) { return e.message }',
    ),
  ).toMatchObject({
    value: 'Output validation failed for tool lookup: bad',
  })
})

it('caps the run at the driver timeout when the caller asks for longer', async () => {
  const started = Date.now()
  const ctx = await createPsychoScriptIsolateDriver({
    allowUnboundedMemory: true,
    timeout: 100,
  }).createContext({ bindings: {}, timeout: 60_000 })
  expect(await ctx.execute('while(true){}')).toMatchObject({
    success: false,
    error: { name: 'TimeoutError' },
  })
  expect(Date.now() - started).toBeLessThan(5_000)
  expect(await ctx.execute('return 1')).toMatchObject({
    success: true,
    value: 1,
  })
})

it('limits concurrent calls before dispatch and resets the budget each run', async () => {
  const execute = vi.fn(async () => 42)
  const ctx = await createPsychoScriptIsolateDriver({
    allowUnboundedMemory: true,
    maxToolCalls: 1,
  }).createContext({ bindings: bindings(execute) })
  expect(
    await ctx.execute('return await Promise.all([lookup(), lookup()])'),
  ).toMatchObject({ success: false })
  expect(execute).toHaveBeenCalledTimes(1)
  expect(await ctx.execute('return await lookup()')).toMatchObject({
    value: 42,
  })
})

it('rejects oversized results, diagnostics and logs without returning partial data', async () => {
  const ctx = await createPsychoScriptIsolateDriver({
    allowUnboundedMemory: true,
    maxOutputBytes: 64,
  }).createContext({ bindings: {} })
  for (const code of [
    'return "a".repeat(100)',
    'console.log("a".repeat(100))',
    'throw Error("a".repeat(100))',
  ]) {
    expect(await ctx.execute(code)).toEqual({
      success: false,
      error: { name: 'OutputLimitError', message: 'Output limit exceeded' },
      logs: [],
    })
  }
})

it('interrupts loops and stalled bindings', async () => {
  const ctx = await driver.createContext({
    timeout: 50,
    bindings: bindings(() => new Promise(() => {})),
  })
  for (const code of ['while(true){}', 'await lookup()']) {
    expect(await ctx.execute(code)).toMatchObject({
      success: false,
      error: { name: 'TimeoutError' },
    })
  }
})

it('honors cancellation and permanently closes the context on disposal', async () => {
  let start!: () => void
  const started = new Promise<void>((resolve) => {
    start = resolve
  })
  const execute = vi.fn(() => {
    start()
    return new Promise(() => {})
  })
  const ctx = await driver.createContext({ bindings: bindings(execute) })
  expect(
    await ctx.execute('await lookup()', { signal: AbortSignal.abort() }),
  ).toMatchObject({ error: { name: 'AbortError' } })
  expect(execute).not.toHaveBeenCalled()
  const running = ctx.execute('await lookup()')
  await started
  await ctx.dispose()
  await ctx.dispose()
  expect(await running).toMatchObject({ error: { name: 'AbortError' } })
  expect(await ctx.execute('return 1')).toMatchObject({
    error: { name: 'DisposedError' },
  })
})
