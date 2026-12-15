import { describe, expect, it } from 'vitest'
import { chat } from '../src/activities/chat/index'
import { executeToolCalls } from '../src/activities/chat/tools/tool-calls'
import { EventType } from '../src/types'
import {
  clientTool,
  collectChunks,
  createMockAdapter,
  ev,
  serverTool,
} from './test-utils'
import type { ChatMiddleware } from '../src/activities/chat/middleware/types'
import type { StreamChunk, Tool, ToolCall } from '../src/types'

/** A promise and the function that resolves it. */
function gate() {
  let open = () => {}
  const opened = new Promise<void>((resolve) => {
    open = resolve
  })
  return { opened, open }
}

/** `true` when `promise` settles within `ms`, else `false`. */
function within(promise: Promise<void>, ms: number) {
  return Promise.race([
    promise.then(() => true),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ms)),
  ])
}

/** A tool that logs its start and end, and gives the event loop a turn between them. */
function loggingTool(name: string, log: Array<string>) {
  return serverTool(name, async () => {
    log.push(`${name} start`)
    await new Promise((resolve) => setTimeout(resolve, 0))
    log.push(`${name} end`)
    return `${name} done`
  })
}

/** A model turn that calls `slow` and then `fast`, then a turn that answers. */
function twoCallBatch() {
  return createMockAdapter({
    iterations: [
      [
        ev.runStarted(),
        ev.toolStart('call-slow', 'slow'),
        ev.toolArgs('call-slow', '{}'),
        ev.toolEnd('call-slow'),
        ev.toolStart('call-fast', 'fast'),
        ev.toolArgs('call-fast', '{}'),
        ev.toolEnd('call-fast'),
        ev.runFinished('tool_calls'),
      ],
      [ev.runStarted(), ev.textContent('Done'), ev.runFinished('stop')],
    ],
  })
}

function runBatch(
  tools: Array<Tool>,
  options: {
    toolExecution?: 'parallel' | 'sequential'
    middleware?: Array<ChatMiddleware>
  } = {},
) {
  const { adapter } = twoCallBatch()
  return collectChunks(
    chat({
      threadId: 'thread-1',
      adapter,
      messages: [{ role: 'user', content: 'Go' }],
      tools,
      ...options,
    }),
  )
}

function resultOrder(chunks: Array<StreamChunk>) {
  return chunks.flatMap((chunk) =>
    chunk.type === EventType.TOOL_CALL_RESULT ? [chunk.toolCallId] : [],
  )
}

function call(id: string, name: string): ToolCall {
  return { id, type: 'function', function: { name, arguments: '{}' } }
}

async function drain(generator: ReturnType<typeof executeToolCalls>) {
  let step = await generator.next()
  while (!step.done) step = await generator.next()
  return step.value.results.map((result) => [result.toolCallId, result.result])
}

describe('server tools of one batch', () => {
  it('run at the same time, and the results keep the call order', async () => {
    const fastStarted = gate()
    let slowSawFast = false
    const slow = serverTool('slow', async () => {
      slowSawFast = await within(fastStarted.opened, 1_000)
      return 'slow done'
    })
    const fast = serverTool('fast', () => {
      fastStarted.open()
      return 'fast done'
    })

    const chunks = await runBatch([slow, fast])

    expect(slowSawFast).toBe(true)
    expect(resultOrder(chunks)).toEqual(['call-slow', 'call-fast'])
  })

  it("run one at a time with toolExecution: 'sequential'", async () => {
    const log: Array<string> = []

    await runBatch([loggingTool('slow', log), loggingTool('fast', log)], {
      toolExecution: 'sequential',
    })

    expect(log).toEqual(['slow start', 'slow end', 'fast start', 'fast end'])
  })

  it('call onBeforeToolCall in call order and onAfterToolCall in finish order', async () => {
    const hooks: Array<string> = []
    const fastDone = gate()
    const slow = serverTool('slow', async () => {
      await fastDone.opened
      return 'slow done'
    })
    const fast = serverTool('fast', () => 'fast done')
    const order: ChatMiddleware = {
      name: 'order',
      onBeforeToolCall: (_ctx, hookCtx) => {
        hooks.push(`before ${hookCtx.toolName}`)
      },
      onAfterToolCall: (_ctx, info) => {
        hooks.push(`after ${info.toolName}`)
        if (info.toolName === 'fast') fastDone.open()
      },
    }

    await runBatch([slow, fast], { middleware: [order] })

    expect(hooks).toEqual([
      'before slow',
      'before fast',
      'after fast',
      'after slow',
    ])
  })

  it('do not start after the run aborts, and get "Operation aborted"', async () => {
    const controller = new AbortController()
    const ran: Array<string> = []
    const tool = (name: string) =>
      serverTool(name, () => {
        ran.push(name)
        return 'ok'
      })

    const results = await drain(
      executeToolCalls(
        [call('a', 'first'), call('b', 'second')],
        [tool('first'), tool('second')],
        'thread-1',
        new Map(),
        new Map(),
        undefined,
        {
          onBeforeToolCall: async (toolCall) => {
            if (toolCall.id === 'b') controller.abort()
          },
        },
        undefined,
        controller.signal,
      ),
    )

    expect(ran).toEqual([])
    expect(results).toEqual([
      ['a', { error: 'Operation aborted' }],
      ['b', { error: 'Operation aborted' }],
    ])
  })

  it('holds later calls while a client tool waits, in sequential mode', async () => {
    const ran: Array<string> = []
    const plain = serverTool('plain', () => {
      ran.push('plain')
      return 'ok'
    })
    const gated = {
      ...serverTool('gated', () => {
        ran.push('gated')
        return 'ok'
      }),
      needsApproval: true,
    }
    const second = serverTool('second', () => {
      ran.push('second')
      return 'ok'
    })

    const generator = executeToolCalls(
      [call('a', 'plain'), call('b', 'client'), call('c', 'second')],
      [plain, clientTool('client'), second],
      'thread-1',
      new Map(),
      new Map(),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      'sequential',
    )
    let step = await generator.next()
    while (!step.done) step = await generator.next()

    expect(ran).toEqual(['plain'])
    expect(
      step.value.needsClientExecution.map((entry) => entry.toolCallId),
    ).toEqual(['b'])
    expect(step.value.results.map((entry) => entry.toolCallId)).toEqual(['a'])

    const held = executeToolCalls(
      [call('a', 'plain'), call('b', 'client'), call('d', 'gated')],
      [plain, clientTool('client'), gated],
      'thread-1',
      new Map(),
      new Map(),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      'sequential',
    )
    let heldStep = await held.next()
    while (!heldStep.done) heldStep = await held.next()

    expect(ran).toEqual(['plain'])
    expect(heldStep.value.needsApproval).toEqual([])
    expect(
      heldStep.value.needsClientExecution.map((entry) => entry.toolCallId),
    ).toEqual(['b'])
  })

  it('runs earlier held calls before a later client tool after an invalid approval', async () => {
    const ran: Array<string> = []
    const plain = serverTool('plain', () => {
      ran.push('plain')
      return 'ok'
    })
    const gated = {
      ...serverTool('gated', () => {
        ran.push('gated')
        return 'ok'
      }),
      needsApproval: true,
      inputSchema: {
        type: 'object',
        properties: { n: { type: 'number' } },
        required: ['n'],
      },
    }

    const generator = executeToolCalls(
      [
        call('s', 'plain'),
        {
          id: 'a',
          type: 'function',
          function: { name: 'gated', arguments: '{}' },
        },
        call('c', 'client'),
      ],
      [plain, gated, clientTool('client')],
      'thread-1',
      new Map(),
      new Map(),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      'sequential',
    )
    let step = await generator.next()
    while (!step.done) step = await generator.next()

    expect(ran).toEqual(['plain'])
    expect(step.value.needsApproval).toEqual([])
    expect(
      step.value.needsClientExecution.map((entry) => entry.toolCallId),
    ).toEqual(['c'])
    expect(step.value.results.map((entry) => entry.toolCallId)).toEqual([
      's',
      'a',
    ])
    expect(step.value.results[1]?.state).toBe('output-error')
  })

  it('stop starting tools in sequential mode once the run aborts', async () => {
    const controller = new AbortController()
    const first = serverTool('first', () => {
      controller.abort()
      return 'ok'
    })
    const second = serverTool('second', () => 'ran')

    const results = await drain(
      executeToolCalls(
        [call('a', 'first'), call('b', 'second')],
        [first, second],
        'thread-1',
        new Map(),
        new Map(),
        undefined,
        undefined,
        undefined,
        controller.signal,
        undefined,
        'sequential',
      ),
    )

    expect(results).toEqual([
      ['a', 'ok'],
      ['b', { error: 'Operation aborted' }],
    ])
  })

  it('let the other tools finish before a failed run rethrows', async () => {
    const after: Array<string> = []
    const slow = serverTool('slow', async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
      return 'slow done'
    })
    const bad = serverTool('bad', () => {
      throw new Error('tool failed')
    })

    const batch = drain(
      executeToolCalls(
        [call('a', 'slow'), call('b', 'bad')],
        [slow, bad],
        'thread-1',
        new Map(),
        new Map(),
        undefined,
        {
          onAfterToolCall: async (info) => {
            after.push(info.toolName)
            if (info.toolName === 'bad') throw new Error('hook failed')
          },
        },
      ),
    )

    await expect(batch).rejects.toThrow('hook failed')
    expect(after).toEqual(['bad', 'slow'])
  })

  it('run the calls prepared before a before-hook aborts', async () => {
    const ran: Array<string> = []
    const tool = (name: string) =>
      serverTool(name, () => {
        ran.push(name)
        return 'ok'
      })

    const batch = drain(
      executeToolCalls(
        [call('a', 'first'), call('b', 'second')],
        [tool('first'), tool('second')],
        'thread-1',
        new Map(),
        new Map(),
        undefined,
        {
          onBeforeToolCall: async (toolCall) =>
            toolCall.id === 'b' ? { type: 'abort' as const } : undefined,
        },
      ),
    )

    await expect(batch).rejects.toThrow('Aborted by middleware')
    expect(ran).toEqual(['first'])
  })

  it('return input requests in call order', async () => {
    const needsInput = (name: string, ms: number) =>
      serverTool(name, async () => {
        await new Promise((resolve) => setTimeout(resolve, ms))
        throw Object.assign(new Error('input'), {
          name: 'MCPInputRequiredError',
          kind: 'form',
          request: {},
        })
      })

    const generator = executeToolCalls(
      [call('a', 'late'), call('b', 'early')],
      [needsInput('late', 20), needsInput('early', 0)],
      'thread-1',
      new Map(),
      new Map(),
    )
    let step = await generator.next()
    while (!step.done) step = await generator.next()

    expect(step.value.inputRequired.map((r) => r.toolCallId)).toEqual([
      'a',
      'b',
    ])
  })

  /** Runs `[first, second]` in one batch. `first` aborts the caller's run. */
  async function abortInBatch(
    second: Tool,
    toolExecution: 'sequential' | 'parallel',
  ) {
    const controller = new AbortController()
    const first = serverTool('first', () => {
      controller.abort()
      return 'ok'
    })
    const { adapter } = createMockAdapter({
      iterations: [
        [
          ev.runStarted(),
          ev.toolStart('call-1', 'first'),
          ev.toolArgs('call-1', '{}'),
          ev.toolEnd('call-1'),
          ev.toolStart('call-2', second.name),
          ev.toolArgs('call-2', '{}'),
          ev.toolEnd('call-2'),
          ev.runFinished('tool_calls'),
        ],
      ],
    })
    const onAbort = { called: false }
    const chunks = await collectChunks(
      chat({
        threadId: 'thread-1',
        adapter,
        messages: [{ role: 'user', content: 'Go' }],
        tools: [first, second],
        toolExecution,
        abortController: controller,
        middleware: [
          {
            name: 'abort-spy',
            onAbort: () => {
              onAbort.called = true
            },
          },
        ],
      }),
    )
    const finished = chunks.filter((c) => c.type === EventType.RUN_FINISHED)
    const results = chunks.flatMap((c) =>
      c.type === EventType.TOOL_CALL_RESULT ? [c.toolCallId] : [],
    )
    return { finished, results, onAbortCalled: onAbort.called }
  }

  for (const mode of ['sequential', 'parallel'] as const) {
    it(`do not end with a client-tool interrupt when the run aborts (${mode})`, async () => {
      const { finished, onAbortCalled } = await abortInBatch(
        clientTool('second'),
        mode,
      )

      expect(finished.filter((c) => c.outcome?.type === 'interrupt')).toEqual(
        [],
      )
      expect(onAbortCalled).toBe(true)
    })
  }

  it('still send RUN_FINISHED and every result when the run aborts in a server-only batch', async () => {
    const { finished, results, onAbortCalled } = await abortInBatch(
      serverTool('second', () => 'ok'),
      'parallel',
    )

    expect(finished).toHaveLength(1)
    expect(finished[0]?.outcome?.type).not.toBe('interrupt')
    expect(results).toEqual(['call-1', 'call-2'])
    expect(onAbortCalled).toBe(true)
  })
})
