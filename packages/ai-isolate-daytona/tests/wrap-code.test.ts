import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createContext, runInContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import {
  DAYTONA_RESULT_MARKER,
  wrapCode,
  wrapKernelCode,
} from '../src/wrap-code'
import type {
  DaytonaExecutionEnvelope,
  ToolResultPayload,
  ToolSchema,
} from '../src/types'

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'then' in value &&
    typeof value.then === 'function'
  )
}

async function runWrappedCode(
  code: string,
  tools: Array<ToolSchema> = [],
  toolResults?: Record<string, ToolResultPayload>,
): Promise<DaytonaExecutionEnvelope> {
  const output: Array<string> = []
  const context = createContext({
    console: {
      log: (value: unknown) => output.push(String(value)),
    },
  })

  const result: unknown = runInContext(
    wrapCode(code, tools, toolResults),
    context,
  )
  if (isPromiseLike(result)) {
    await result
  }

  const markedOutput = output.find((line) =>
    line.startsWith(DAYTONA_RESULT_MARKER),
  )
  if (!markedOutput) {
    throw new Error('wrapped code did not emit Daytona marker')
  }

  return JSON.parse(
    markedOutput.slice(DAYTONA_RESULT_MARKER.length),
  ) as DaytonaExecutionEnvelope
}

describe('wrapCode', () => {
  it('prints a marked JSON envelope instead of relying on codeRun return value', () => {
    const wrapped = wrapCode('return 1 + 1', [])
    expect(wrapped).toContain(DAYTONA_RESULT_MARKER)
    expect(wrapped).toContain('__hostConsole.log')
    expect(wrapped).toContain("status: 'done'")
    expect(wrapped).toContain('return 1 + 1')
  })

  it('includes cached tool results for replay rounds', () => {
    const wrapped = wrapCode(
      'return await add({ a: 2, b: 3 })',
      [{ name: 'add', description: 'Add numbers', inputSchema: {} }],
      { tc_0: { success: true, value: 5 } },
    )

    expect(wrapped).toContain('"tc_0"')
    expect(wrapped).toContain('"success":true')
    expect(wrapped).toContain('"value":5')
  })

  it('captures user console output in the protocol logs', () => {
    const wrapped = wrapCode('console.log("hello")', [])
    expect(wrapped).toContain('const console =')
    expect(wrapped).toContain('__logs.push')
    expect(wrapped).toContain('logs: __logs')
  })

  it('executes wrapped code and emits a done envelope', async () => {
    const envelope = await runWrappedCode('return 1 + 1')

    expect(envelope).toEqual({
      status: 'done',
      success: true,
      value: 2,
      logs: [],
    })
  })

  it('captures console output in an executable wrapper', async () => {
    const envelope = await runWrappedCode(`
      console.log("hello", { target: "world" });
      console.warn("careful");
      return "ok";
    `)

    expect(envelope.status).toBe('done')
    if (envelope.status === 'done') {
      expect(envelope.logs).toEqual([
        'hello {"target":"world"}',
        'WARN: careful',
      ])
    }
  })

  it('does not fail execution when console arguments cannot JSON serialize', async () => {
    const envelope = await runWrappedCode(`
      const circular = {};
      circular.self = circular;
      console.log("circular", circular);
      console.info("bigint", 1n);
      console.error("failed", new TypeError("boom"));
      return "ok";
    `)

    expect(envelope.status).toBe('done')
    if (envelope.status === 'done') {
      expect(envelope.success).toBe(true)
      expect(envelope.logs).toEqual([
        'circular [object Object]',
        'INFO: bigint 1',
        'ERROR: failed TypeError: boom',
      ])
    }
  })

  it('normalizes non-Error thrown values in the failure envelope', async () => {
    const nullEnvelope = await runWrappedCode('throw null')
    const undefinedEnvelope = await runWrappedCode('throw undefined')
    const stringEnvelope = await runWrappedCode('throw "boom"')

    expect(nullEnvelope).toMatchObject({
      status: 'done',
      success: false,
      error: { name: 'Error', message: 'null' },
    })
    expect(undefinedEnvelope).toMatchObject({
      status: 'done',
      success: false,
      error: { name: 'Error', message: 'undefined' },
    })
    expect(stringEnvelope).toMatchObject({
      status: 'done',
      success: false,
      error: { name: 'Error', message: 'boom' },
    })
  })

  it('emits need_tools for missing tool results', async () => {
    const envelope = await runWrappedCode('return await add({ a: 2, b: 3 })', [
      { name: 'add', description: 'Add numbers', inputSchema: {} },
    ])

    expect(envelope).toEqual({
      status: 'need_tools',
      toolCalls: [{ id: 'tc_0', name: 'add', args: { a: 2, b: 3 } }],
      logs: [],
    })
  })

  it('sends an empty object for a tool that the code calls without an argument', async () => {
    const envelope = await runWrappedCode('return await getUser()', [
      { name: 'getUser', description: 'Get the user', inputSchema: {} },
    ])

    expect(envelope).toMatchObject({
      toolCalls: [{ name: 'getUser', args: {} }],
    })
  })

  it('replays successful cached tool results', async () => {
    const envelope = await runWrappedCode(
      'return await add({ a: 2, b: 3 })',
      [{ name: 'add', description: 'Add numbers', inputSchema: {} }],
      { tc_0: { success: true, value: 5 } },
    )

    expect(envelope).toEqual({
      status: 'done',
      success: true,
      value: 5,
      logs: [],
    })
  })

  it('replays failed cached tool results as execution errors', async () => {
    const envelope = await runWrappedCode(
      'return await add({ a: 2, b: 3 })',
      [{ name: 'add', description: 'Add numbers', inputSchema: {} }],
      { tc_0: { success: false, error: 'Tool failed' } },
    )

    expect(envelope.status).toBe('done')
    if (envelope.status === 'done') {
      expect(envelope.success).toBe(false)
      expect(envelope.error?.message).toBe('Tool failed')
    }
  })

  it('ends the process after a round, also when a timer is still active', async () => {
    const wrapped = wrapCode(
      `const timer = setInterval(() => {}, 1000)
      try {
        return await echo({ text: 'x'.repeat(200_000) })
      } finally {
        clearInterval(timer)
      }`,
      [{ name: 'echo', description: 'echo', inputSchema: {} }],
    )

    // Rejects when the process is still alive after the timeout.
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ['-e', wrapped],
      { timeout: 4000 },
    )

    expect(
      JSON.parse(stdout.slice(DAYTONA_RESULT_MARKER.length)),
    ).toMatchObject({
      status: 'need_tools',
      toolCalls: [{ name: 'echo', args: { text: 'x'.repeat(200_000) } }],
    })
  })

  it.each([
    ['returns', `return 1`, { success: true, value: 1 }],
    [
      'throws',
      `throw new Error('stop')`,
      { success: false, error: { message: 'stop' } },
    ],
    [
      'calls a tool with an input that JSON cannot hold',
      `return await echo({ size: 1n })`,
      { success: false, error: { name: 'TypeError' } },
    ],
  ])(
    'ends the process when a program with an active timer %s',
    async (_title, code, expected) => {
      const wrapped = wrapCode(`setInterval(() => {}, 1000); ${code}`, [
        { name: 'echo', description: 'echo', inputSchema: {} },
      ])

      // Rejects when the process is still alive after the timeout.
      const { stdout } = await promisify(execFile)(
        process.execPath,
        ['-e', wrapped],
        { timeout: 4000 },
      )

      expect(
        JSON.parse(stdout.slice(DAYTONA_RESULT_MARKER.length)),
      ).toMatchObject({ status: 'done', ...expected })
    },
  )

  it('emits an outer error envelope when the result marker cannot serialize', async () => {
    const envelope = await runWrappedCode(`
      const value = {};
      value.self = value;
      return value;
    `)

    expect(envelope.status).toBe('error')
    if (envelope.status === 'error') {
      expect(envelope.error.message).toContain('circular')
    }
  })

  it('reports a serialization error even when its properties throw', async () => {
    const envelope = await runWrappedCode(`
      return { toJSON() { throw { get name() { throw 1 }, message: 'bad JSON' } } };
    `)
    expect(envelope).toEqual({
      status: 'error',
      error: { name: 'Error', message: 'bad JSON' },
    })
  })

  it('normalizes non-Error outer serialization failures', async () => {
    const envelope = await runWrappedCode(`
      return {
        toJSON() {
          throw null;
        }
      };
    `)

    expect(envelope).toEqual({
      status: 'error',
      error: {
        name: 'Error',
        message: 'null',
      },
    })
  })
})

describe('wrapKernelCode', () => {
  it('prints the envelope before the last statement of the run ends', async () => {
    const output: Array<string> = []
    const context = createContext({
      setTimeout,
      console: { log: (value: unknown) => output.push(String(value)) },
    })
    const wrapped = wrapKernelCode(
      'await new Promise((resolve) => setTimeout(resolve, 10)); return 1 + 1',
      [],
    )

    // A kernel runs the code like the body of an async function.
    await runInContext(`(async () => {${wrapped}})()`, context)

    expect(output).toEqual([
      `${DAYTONA_RESULT_MARKER}{"status":"done","success":true,"value":2,"logs":[]}`,
    ])
    // The kernel rejects a line break after `await`.
    expect(wrapped).toMatch(/^ *await \(/m)
  })
})
