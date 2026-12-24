import { deflateSync } from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CapabilityRegistry, EventType } from '@tanstack/ai'
import { streamControlPlan } from '../src/control-plan'
import { createComputerUse } from '../src/create-computer-use'
import { computerSafetyCheck } from '../src/safety-check'
import type { ControlSession } from '../src/control-plan'
import type {
  ChatMiddlewareContext,
  GenericInterruptResolution,
  InterruptResolutionCollection,
  ModelMessage,
} from '@tanstack/ai'
import type { ComputerDriver, ComputerDriverFactory } from '../src/types'
import type { ActionResolver, ResolvedAction } from '../src/resolve-action'

const PNG_BYTES = new Uint8Array([137, 80, 78, 71])
const PNG_BASE64 = 'iVBORw=='
const ZOOM_BYTES = new Uint8Array([1, 2, 3])
const ZOOM_BASE64 = 'AQID'

const THREAD = 'thread'
const CLICK = { action: { type: 'click', x: 10, y: 20, button: 'left' } }
const TYPE = { action: { type: 'type', text: 'hi' } }
const CHECK = { id: 'sc_1', code: 'malicious_instructions', message: 'Look.' }
const CHECKED_CLICK = { ...CLICK, pending_safety_checks: [CHECK] }
const NOT_EXECUTED =
  'Not executed: an earlier computer action in this turn failed.'
const FULL_URL = 'a full URL that starts with https:// or http://'
const LEFT_CLICK = { action: 'left_click', coordinate: [10, 20] }
const TYPE_HI = { action: 'type', text: 'hi' }
const BATCHED =
  'Done. A later action of this turn returns the screenshot. If that action fails, take a screenshot.'

function screenshotOf(base64: string) {
  return [
    {
      type: 'image',
      source: { type: 'data', value: base64, mimeType: 'image/png' },
    },
  ]
}

/** A gate that holds an action until the test opens it. */
function createGate() {
  let open = () => {}
  const gate = new Promise<void>((resolve) => {
    open = resolve
  })
  return { gate, open }
}

interface DriverOptions {
  zoom?: boolean
  cursor?: boolean
  navigate?: boolean
  /** `click` throws while this returns true. */
  failClick?: () => boolean
  /** `click` waits for this promise. */
  clickGate?: Promise<void>
  /** The bytes that `screenshot` returns. The default is `PNG_BYTES`. */
  screenshot?: Uint8Array
}

/** A driver that records its calls in order. */
function createDriver(options: DriverOptions = {}) {
  const calls: Array<string> = []
  const record = (name: string) => async () => {
    calls.push(name)
  }
  const driver: ComputerDriver = {
    display: { width: 1024, height: 768 },
    environment: 'browser',
    screenshot: async () => {
      calls.push('screenshot')
      return options.screenshot ?? PNG_BYTES
    },
    click: async () => {
      calls.push('click:start')
      await options.clickGate
      if (options.failClick?.()) throw new Error('click failed')
      calls.push('click:end')
    },
    move: record('move'),
    mouseDown: record('mouseDown'),
    mouseUp: record('mouseUp'),
    scroll: record('scroll'),
    keyDown: record('keyDown'),
    keyUp: record('keyUp'),
    press: record('press'),
    type: record('type'),
    close: record('close'),
  }
  if (options.zoom) driver.zoom = async () => ZOOM_BYTES
  if (options.cursor) driver.cursorPosition = async () => ({ x: 7, y: 9 })
  if (options.navigate) {
    driver.navigate = async (url) => {
      calls.push(`navigate:${url}`)
    }
  }
  return { driver, calls }
}

interface FactoryOptions extends DriverOptions {
  /** `create` throws while this returns true. */
  failCreate?: () => boolean
  /** `close` throws while this returns true. */
  failClose?: () => boolean
}

/** A factory that records each created machine and each close. */
function createFactory(options: FactoryOptions = {}) {
  const created: Array<string> = []
  const closed: Array<string> = []
  const machines = new Map<string, Array<string>>()
  const factory: ComputerDriverFactory = {
    display: { width: 1280, height: 800 },
    environment: 'linux',
    capabilities: {
      zoom: options.zoom ?? false,
      cursorPosition: options.cursor ?? false,
      navigate: options.navigate ?? false,
    },
    async create({ threadId }) {
      created.push(threadId)
      if (options.failCreate?.()) throw new Error('create failed')
      const { driver, calls } = createDriver(options)
      driver.close = async () => {
        closed.push(threadId)
        if (options.failClose?.()) throw new Error('close failed')
      }
      machines.set(threadId, calls)
      return driver
    },
    async close() {
      closed.push('factory')
    },
  }
  return { factory, created, closed, machines }
}

interface SetupOptions {
  screenshotDelay?: number | { quietMs: number; maxMs: number; pollMs: number }
  guardScreenshots?: boolean | 'target'
  idleTimeout?: number | false
  actionResolver?: ActionResolver
  maxResolvedTurns?: number
  maxResolvedActions?: number
  batchScreenshots?: boolean
}

/** `createComputerUse`, plus helpers that call its tools as `chat()` does. */
function setupWith(
  driver: ComputerDriver | ComputerDriverFactory,
  options: SetupOptions = {},
) {
  const computer = createComputerUse({
    driver,
    screenshotDelay: options.screenshotDelay ?? 0,
    guardScreenshots: options.guardScreenshots,
    idleTimeout: options.idleTimeout,
    actionResolver: options.actionResolver,
    maxResolvedTurns: options.maxResolvedTurns,
    maxResolvedActions: options.maxResolvedActions,
    batchScreenshots: options.batchScreenshots,
  })
  const [computerTool, navigateTool] = computer.tools
  const execute = (
    input: unknown,
    toolCallId = 'call_1',
    threadId = THREAD,
  ) => {
    if (computerTool.name !== 'computer' || !computerTool.execute)
      throw new Error('Missing computer tool.')
    return computerTool.execute(input, {
      toolCallId,
      threadId,
      emitCustomEvent() {},
    })
  }
  const navigate = (url: string, threadId = THREAD) => {
    if (navigateTool?.name !== 'navigate' || !navigateTool.execute)
      throw new Error('There is no navigate tool.')
    return navigateTool.execute(
      { url },
      { toolCallId: 'call_nav', threadId, emitCustomEvent() {} },
    )
  }
  return { ...computer, execute, navigate }
}

function setup(options: DriverOptions & SetupOptions = {}) {
  const { driver, calls } = createDriver(options)
  return { ...setupWith(driver, options), calls }
}

type Computer = ReturnType<typeof createComputerUse>

function createContext(
  phase: ChatMiddlewareContext['phase'],
  messages: Array<ModelMessage> = [],
  threadId = THREAD,
): ChatMiddlewareContext {
  return {
    requestId: 'request',
    streamId: 'stream',
    runId: 'run',
    threadId,
    phase,
    iteration: 0,
    chunkIndex: 0,
    callMetadata: {},
    abort() {},
    retry() {},
    emitCustomEvent() {},
    emitActivity() {},
    context: undefined,
    defer() {},
    activity: 'chat',
    provider: 'openai',
    model: 'gpt-6.1-sol',
    source: 'server',
    streaming: true,
    systemPrompts: [],
    messageCount: messages.length,
    hasTools: true,
    currentMessageId: null,
    accumulatedContent: '',
    messages,
    createId: (prefix) => prefix,
    capabilities: new CapabilityRegistry(),
    get: () => {
      throw new Error('unused')
    },
    getOptional: () => undefined,
    provide() {},
  }
}

function toolCall(id: string, input: unknown, name = 'computer') {
  return {
    id,
    type: 'function' as const,
    function: { name, arguments: JSON.stringify(input) },
  }
}

/** Run the boundary hook at `beforeTools` with one assistant tool-call message. */
function boundary(
  computer: Computer,
  toolCalls: Array<ReturnType<typeof toolCall>>,
  threadId = THREAD,
) {
  const messages: Array<ModelMessage> = [
    { role: 'user', content: 'Click the button.' },
    { role: 'assistant', content: null, toolCalls },
  ]
  return computer.middleware.onInterruptBoundary?.({
    ...createContext('beforeTools', messages, threadId),
    phase: 'beforeTools',
  })
}

/** Run `onBeforeToolCall` for one call of a turn, as `chat()` does before the tool runs. */
function beforeToolCall(
  computer: Computer,
  toolCalls: Array<ReturnType<typeof toolCall>>,
  call: ReturnType<typeof toolCall>,
) {
  const messages: Array<ModelMessage> = [
    { role: 'user', content: 'Fill the form.' },
    { role: 'assistant', content: null, toolCalls },
  ]
  return computer.middleware.onBeforeToolCall?.(
    createContext('beforeTools', messages),
    {
      toolCall: call,
      tool: undefined,
      args: JSON.parse(call.function.arguments),
      toolName: call.function.name,
      toolCallId: call.id,
    },
  )
}

function beforeModel(computer: Computer, threadId = THREAD) {
  return computer.middleware.onConfig?.(
    createContext('beforeModel', [], threadId),
    { messages: [], systemPrompts: [], tools: [] },
  )
}

type Resolution = GenericInterruptResolution<typeof computerSafetyCheck>

function safetyRequest(key: string) {
  return computerSafetyCheck.interrupt({
    key,
    reason: 'computer-safety-check',
    message: 'Look.',
    payload: { checks: [CHECK], action: CLICK.action },
  })
}

function answer(key: string, approved: boolean): Resolution {
  return {
    request: safetyRequest(key),
    status: 'resolved',
    response: { approved },
  }
}

function cancelled(key: string): Resolution {
  return { request: safetyRequest(key), status: 'cancelled' }
}

function resolve(
  computer: Computer,
  items: Array<Resolution>,
  threadId = THREAD,
) {
  const collection: InterruptResolutionCollection<typeof computerSafetyCheck> =
    {
      // TypeScript cannot tie a generic return to one definition. The chat
      // engine uses the same cast.
      for: () => items as never,
      all: () => items,
    }
  return computer.middleware.onInterruptResolution?.(
    createContext('init', [], threadId),
    collection,
  )
}

/** Wait for a macrotask, so that every pending promise step runs. */
function settle() {
  return new Promise((done) => setTimeout(done, 0))
}

afterEach(() => {
  vi.useRealTimers()
})

describe('createComputerUse tool', () => {
  it('is the computer tool with the driver metadata', () => {
    const {
      tools: [tool],
      interrupt,
    } = setup({ zoom: true })

    expect(tool.name).toBe('computer')
    expect(tool.metadata).toEqual({
      __kind: 'computer_use',
      display: { width: 1024, height: 768 },
      environment: 'browser',
      capabilities: { zoom: true, cursorPosition: false },
    })
    expect(interrupt).toBe(computerSafetyCheck)
  })

  it('gives the cursorPosition capability from the driver', () => {
    const {
      tools: [tool],
    } = setup({ cursor: true })

    expect(tool.metadata?.capabilities).toEqual({
      zoom: false,
      cursorPosition: true,
    })
  })

  it('takes the metadata from the factory before any machine exists', () => {
    const { factory, created } = createFactory({ cursor: true })
    const {
      tools: [tool],
    } = setupWith(factory)

    expect(tool.metadata).toEqual({
      __kind: 'computer_use',
      display: { width: 1280, height: 800 },
      environment: 'linux',
      capabilities: { zoom: false, cursorPosition: true },
    })
    expect(created).toEqual([])
  })

  it('returns a screenshot after an action', async () => {
    const computer = setup()

    await expect(computer.execute(CLICK)).resolves.toEqual(
      screenshotOf(PNG_BASE64),
    )
    expect(computer.calls).toEqual(['click:start', 'click:end', 'screenshot'])
  })

  it('sends only the screenshot bytes when the driver returns a small Node Buffer', async () => {
    // Node puts a small Buffer in a shared pool, so its ArrayBuffer holds other data too.
    const computer = setup({ screenshot: Buffer.from(PNG_BYTES) })

    await expect(computer.execute(CLICK)).resolves.toEqual(
      screenshotOf(PNG_BASE64),
    )
  })

  it('returns the zoom image and the cursor position as text', async () => {
    const computer = setup({ zoom: true, cursor: true })

    await expect(
      computer.execute({ action: 'zoom', region: [0, 0, 10, 10] }),
    ).resolves.toEqual(screenshotOf(ZOOM_BASE64))
    await expect(computer.execute({ action: 'cursor_position' })).resolves.toBe(
      'X=7,Y=9',
    )
    expect(computer.calls).toEqual([])
  })

  it('waits for a changed frame to settle and bounds an idle wait', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const frame = new Uint8Array([1])
    const { driver } = createDriver()
    driver.screenshot = async () => frame.slice()
    const computer = setupWith(driver, {
      screenshotDelay: { quietMs: 10, pollMs: 5, maxMs: 50 },
    })
    const first = computer.execute({ action: 'screenshot' })
    await vi.advanceTimersByTimeAsync(10)
    expect(await first).toEqual(screenshotOf('AQ=='))
    const again = computer.execute({ actions: [{ type: 'screenshot' }] })
    await vi.advanceTimersByTimeAsync(10)
    expect(await again).toEqual(screenshotOf('AQ=='))
    const second = computer.execute(CLICK)
    await vi.advanceTimersByTimeAsync(10)
    frame[0] = 2
    await vi.advanceTimersByTimeAsync(15)
    expect(await second).toEqual(screenshotOf('Ag=='))
    const third = computer.execute(CLICK)
    await vi.advanceTimersByTimeAsync(50)
    expect(await third).toEqual(screenshotOf('Ag=='))
    await computer.close()
  })

  it('guards a provider call against the last full screenshot of that thread', async () => {
    const screen = new Uint8Array([1])
    const computer = setup({
      guardScreenshots: true,
      screenshot: screen,
      zoom: true,
    })
    await computer.execute({ action: { type: 'screenshot' } })
    await computer.execute(CLICK)
    screen[0] = 2
    // The action does not run. The model gets the screen now and a reason.
    const changed = [
      { type: 'text', content: expect.stringContaining('did not run') },
      ...screenshotOf('Ag=='),
    ]
    expect(await computer.execute({ actions: [CLICK.action] })).toEqual(changed)
    expect(await computer.execute(TYPE, 'call_2', 'other')).toEqual(changed)
    expect(computer.calls.filter((c) => c === 'click:start')).toHaveLength(1)
    expect(computer.calls).not.toContain('type')
    // The model saw that screen, so the next action runs.
    await computer.execute(CLICK, 'call_3')
    expect(computer.calls.filter((c) => c === 'click:start')).toHaveLength(2)
    await computer.close()
  })

  it('rejects an incomplete task configuration before exposing raw tools', () => {
    const { driver } = createDriver()
    const incomplete = { driver, permissions: () => undefined }
    // @ts-expect-error A JavaScript caller might omit the planner.
    expect(() => createComputerUse(incomplete)).toThrow(
      'both planner and permissions',
    )
  })

  it('rejects invalid adaptive delays before starting the driver', () => {
    expect(() =>
      setup({ screenshotDelay: { quietMs: 5, pollMs: 0, maxMs: 30 } }),
    ).toThrow(RangeError)
  })

  it('takes the screenshot only after screenshotDelay', async () => {
    vi.useFakeTimers()
    const computer = setup({ screenshotDelay: 500 })

    const result = computer.execute(CLICK)
    await vi.advanceTimersByTimeAsync(499)
    expect(computer.calls).toEqual(['click:start', 'click:end'])
    await vi.advanceTimersByTimeAsync(1)

    await expect(result).resolves.toEqual(screenshotOf(PNG_BASE64))
    expect(computer.calls).toEqual(['click:start', 'click:end', 'screenshot'])
  })

  it('takes the screenshot 250 ms after the action by default', async () => {
    vi.useFakeTimers()
    const { driver, calls } = createDriver()
    const [computerTool] = createComputerUse({ driver }).tools

    const result = computerTool.execute!(CLICK)
    await vi.advanceTimersByTimeAsync(249)
    expect(calls).toEqual(['click:start', 'click:end'])
    await vi.advanceTimersByTimeAsync(1)

    await expect(result).resolves.toEqual(screenshotOf(PNG_BASE64))
    expect(calls).toEqual(['click:start', 'click:end', 'screenshot'])
  })

  it('runs concurrent calls one at a time, in call order', async () => {
    const { gate, open } = createGate()
    const computer = setup({ clickGate: gate })

    const first = computer.execute(CLICK, 'call_1')
    const second = computer.execute(TYPE, 'call_2')
    await vi.waitFor(() => expect(computer.calls).toEqual(['click:start']))
    open()
    await Promise.all([first, second])

    expect(computer.calls).toEqual([
      'click:start',
      'click:end',
      'screenshot',
      'type',
      'screenshot',
    ])
  })
})

describe('createComputerUse batched screenshots', () => {
  /** The tool calls of one model turn, `call_1` to `call_n`. */
  function turnOf(...inputs: Array<unknown>) {
    return inputs.map((input, index) => toolCall(`call_${index + 1}`, input))
  }

  /** Run the before hook, then the tool, for each call of the turn in order. */
  async function runTurn(
    computer: ReturnType<typeof setup>,
    ...inputs: Array<unknown>
  ) {
    const calls = turnOf(...inputs)
    const results = []
    for (const call of calls) {
      await beforeToolCall(computer, calls, call)
      results.push(
        await computer.execute(JSON.parse(call.function.arguments), call.id),
      )
    }
    return results
  }

  it('takes one screenshot after the last Anthropic call of a turn', async () => {
    const computer = setup()

    expect(await runTurn(computer, LEFT_CLICK, TYPE_HI)).toEqual([
      BATCHED,
      screenshotOf(PNG_BASE64),
    ])
    expect(computer.calls).toEqual([
      'click:start',
      'click:end',
      'type',
      'screenshot',
    ])
  })

  it('skips the screenshot delay of a batched call', async () => {
    vi.useFakeTimers()
    const computer = setup({ screenshotDelay: 10_000 })
    const [click, type] = [
      toolCall('call_1', LEFT_CLICK),
      toolCall('call_2', TYPE_HI),
    ]
    await beforeToolCall(computer, [click, type], click)

    // No timer runs: the call returns before any delay ends.
    await expect(computer.execute(LEFT_CLICK, 'call_1')).resolves.toBe(BATCHED)
  })

  it('keeps the screenshot when only zoom follows', async () => {
    const computer = setup({ zoom: true })

    const [click] = await runTurn(computer, LEFT_CLICK, {
      action: 'zoom',
      region: [0, 0, 10, 10],
    })

    expect(click).toEqual(screenshotOf(PNG_BASE64))
  })

  it('keeps the screenshot when a later call has bad arguments', async () => {
    const computer = setup()
    const click = toolCall('call_1', LEFT_CLICK)
    // No action string: this call takes no screenshot.
    const broken = toolCall('call_2', { coordinate: [10, 20] })
    await beforeToolCall(computer, [click, broken], click)

    await expect(computer.execute(LEFT_CLICK, 'call_1')).resolves.toEqual(
      screenshotOf(PNG_BASE64),
    )
  })

  it('tells the model to take a screenshot if a later call fails', async () => {
    let clicks = 0
    const computer = setup({ failClick: () => ++clicks > 1 })
    const calls = turnOf(LEFT_CLICK, LEFT_CLICK)
    for (const call of calls) await beforeToolCall(computer, calls, call)

    const first = await computer.execute(LEFT_CLICK, 'call_1')
    await expect(computer.execute(LEFT_CLICK, 'call_2')).rejects.toThrow()

    expect(first).toBe(BATCHED)
    expect(first).toContain('If that action fails, take a screenshot.')
  })

  it('lets a later navigate take the screenshot', async () => {
    const computer = setup({ navigate: true })
    const click = toolCall('call_1', LEFT_CLICK)
    const navigate = toolCall(
      'call_nav',
      { url: 'https://tanstack.com' },
      'navigate',
    )
    await beforeToolCall(computer, [click, navigate], click)

    await expect(computer.execute(LEFT_CLICK, 'call_1')).resolves.toBe(BATCHED)
  })

  it('takes a screenshot for each OpenAI call of a turn', async () => {
    const computer = setup()

    expect(await runTurn(computer, CLICK, TYPE)).toEqual([
      screenshotOf(PNG_BASE64),
      screenshotOf(PNG_BASE64),
    ])
  })

  it('takes a screenshot for each call with batchScreenshots false', async () => {
    const computer = setup({ batchScreenshots: false })

    expect(await runTurn(computer, LEFT_CLICK, TYPE_HI)).toEqual([
      screenshotOf(PNG_BASE64),
      screenshotOf(PNG_BASE64),
    ])
  })

  it('forgets a batched call at the next model call', async () => {
    const computer = setup()
    const [click, type] = [
      toolCall('call_1', LEFT_CLICK),
      toolCall('call_2', TYPE_HI),
    ]
    await beforeToolCall(computer, [click, type], click)
    await beforeModel(computer)

    await expect(computer.execute(LEFT_CLICK, 'call_1')).resolves.toEqual(
      screenshotOf(PNG_BASE64),
    )
  })
})

describe('createComputerUse failed turn', () => {
  it('stops the turn after a failed action until the next model call', async () => {
    let isBroken = true
    const computer = setup({ failClick: () => isBroken })

    await expect(computer.execute(CLICK, 'call_1')).rejects.toThrow(
      'click failed',
    )
    await expect(computer.execute(TYPE, 'call_2')).rejects.toThrow(NOT_EXECUTED)
    isBroken = false
    await beforeModel(computer)

    await expect(computer.execute(CLICK, 'call_3')).resolves.toEqual(
      screenshotOf(PNG_BASE64),
    )
    expect(computer.calls).toEqual([
      'click:start',
      'click:start',
      'click:end',
      'screenshot',
    ])
  })
})

describe('createComputerUse safety checks', () => {
  it('refuses a call with checks that nobody approved', async () => {
    const computer = setup()

    await expect(computer.execute(CHECKED_CLICK)).rejects.toThrow('Refused')
    expect(computer.calls).toEqual([])
  })

  it('refuses a call whose checks do not parse', async () => {
    const computer = setup()

    await expect(
      computer.execute({ ...CLICK, pending_safety_checks: [{ code: 'x' }] }),
    ).rejects.toThrow('Refused')
    expect(computer.calls).toEqual([])
  })

  it('emits one interrupt per computer call with checks', async () => {
    const computer = setup()

    const result = await boundary(computer, [
      toolCall('call_1', CHECKED_CLICK),
      toolCall('call_2', CLICK),
      toolCall('call_3', CHECKED_CLICK, 'search'),
    ])

    expect(result?.interrupts).toEqual([
      expect.objectContaining({
        definition: computerSafetyCheck,
        key: 'call_1',
        payload: { checks: [CHECK], action: CLICK.action },
      }),
    ])
  })

  it('sends the OpenAI actions list as the action', async () => {
    const computer = setup()
    const actions = [CLICK.action, TYPE.action]

    const result = await boundary(computer, [
      toolCall('call_1', { actions, pending_safety_checks: [CHECK] }),
    ])

    expect(result?.interrupts[0]?.payload).toEqual({
      checks: [CHECK],
      action: actions,
    })
  })

  it('emits nothing outside beforeTools', async () => {
    const computer = setup()

    const result = await computer.middleware.onInterruptBoundary?.({
      ...createContext('afterTools', [
        {
          role: 'assistant',
          content: null,
          toolCalls: [toolCall('c', CHECKED_CLICK)],
        },
      ]),
      phase: 'afterTools',
    })

    expect(result).toBeUndefined()
  })

  it('runs an approved call and does not ask again', async () => {
    const computer = setup()

    expect(await resolve(computer, [answer('call_1', true)])).toEqual({
      toolResume: 'continue',
    })
    expect(
      await boundary(computer, [toolCall('call_1', CHECKED_CLICK)]),
    ).toBeUndefined()
    await expect(computer.execute(CHECKED_CLICK, 'call_1')).resolves.toEqual(
      screenshotOf(PNG_BASE64),
    )
  })

  it('cancels a declined call and does not ask again', async () => {
    const computer = setup()

    expect(await resolve(computer, [answer('call_1', false)])).toEqual({
      toolResume: 'cancel',
    })
    expect(
      await boundary(computer, [toolCall('call_1', CHECKED_CLICK)]),
    ).toBeUndefined()
    await expect(computer.execute(CHECKED_CLICK, 'call_1')).rejects.toThrow(
      'Refused',
    )
  })

  it('cancels the batch when one answer is cancelled', async () => {
    const computer = setup()

    const result = await resolve(computer, [
      answer('call_1', true),
      cancelled('call_2'),
    ])

    expect(result).toEqual({ toolResume: 'cancel' })
    await expect(computer.execute(CHECKED_CLICK, 'call_1')).rejects.toThrow(
      'Refused',
    )
  })

  it('runs no action of a batch that nobody approved', async () => {
    const computer = setup()
    const batch = {
      actions: [CLICK.action, TYPE.action],
      pending_safety_checks: [CHECK],
    }

    await expect(computer.execute(batch, 'call_1')).rejects.toThrow('Refused')
    expect(computer.calls).toEqual([])
  })

  it('does not unlock a call with an approval for another call', async () => {
    const computer = setup()

    await resolve(computer, [answer('call_2', true)])

    await expect(computer.execute(CHECKED_CLICK, 'call_1')).rejects.toThrow(
      'Refused',
    )
    expect(computer.calls).toEqual([])
  })

  it('has no opinion without safety-check answers', async () => {
    const computer = setup()

    expect(await resolve(computer, [])).toBeUndefined()
  })
})

describe('createComputerUse threads', () => {
  it('gives each thread its own machine from the factory', async () => {
    const { factory, created, machines } = createFactory()
    const computer = setupWith(factory)

    await computer.execute(CLICK, 'call_1', 'a')
    await computer.execute(TYPE, 'call_2', 'b')

    expect(created).toEqual(['a', 'b'])
    expect(machines.get('a')).toEqual([
      'click:start',
      'click:end',
      'screenshot',
    ])
    expect(machines.get('b')).toEqual(['type', 'screenshot'])
  })

  it('runs two threads one at a time on a shared driver', async () => {
    const { gate, open } = createGate()
    const { driver, calls } = createDriver({ clickGate: gate })
    const computer = setupWith(driver)
    const first = computer.execute(CLICK, 'call_1', 'a')
    const second = computer.execute(CLICK, 'call_2', 'b')
    await new Promise((done) => setTimeout(done, 0))

    expect(calls).toEqual(['click:start'])
    open()
    await Promise.all([first, second])
    expect(calls).toEqual([
      'click:start',
      'click:end',
      'screenshot',
      'click:start',
      'click:end',
      'screenshot',
    ])
  })

  it('runs two factory threads at the same time', async () => {
    const { gate, open } = createGate()
    const { factory, machines } = createFactory({ clickGate: gate })
    const computer = setupWith(factory)
    const first = computer.execute(CLICK, 'call_1', 'a')
    const second = computer.execute(CLICK, 'call_2', 'b')
    await new Promise((done) => setTimeout(done, 0))

    expect(machines.get('a')).toEqual(['click:start'])
    expect(machines.get('b')).toEqual(['click:start'])
    open()
    await Promise.all([first, second])
  })

  it('creates one machine for two calls at once on a new thread', async () => {
    const { factory, created, machines } = createFactory()
    const computer = setupWith(factory)

    await Promise.all([
      computer.execute(CLICK, 'call_1', 'a'),
      computer.execute(TYPE, 'call_2', 'a'),
    ])

    expect(created).toEqual(['a'])
    expect(machines.get('a')).toEqual([
      'click:start',
      'click:end',
      'screenshot',
      'type',
      'screenshot',
    ])
  })

  it('uses one shared thread for calls with no context', async () => {
    const { factory, created } = createFactory()
    const {
      tools: [tool],
    } = setupWith(factory)

    await tool.execute?.(CLICK)
    await tool.execute?.(TYPE)

    expect(created).toHaveLength(1)
  })

  it('keeps the approvals per thread', async () => {
    const computer = setup()

    await resolve(computer, [answer('call_1', true)], 'a')
    const otherThread = await boundary(
      computer,
      [toolCall('call_1', CHECKED_CLICK)],
      'b',
    )

    expect(otherThread?.interrupts).toHaveLength(1)
    await expect(
      computer.execute(CHECKED_CLICK, 'call_1', 'b'),
    ).rejects.toThrow('Refused')
    await expect(
      computer.execute(CHECKED_CLICK, 'call_1', 'a'),
    ).resolves.toEqual(screenshotOf(PNG_BASE64))
  })

  it('keeps the failed-turn flag per thread', async () => {
    const computer = setup({ failClick: () => true })

    await expect(computer.execute(CLICK, 'call_1', 'a')).rejects.toThrow(
      'click failed',
    )
    await expect(computer.execute(TYPE, 'call_2', 'b')).resolves.toEqual(
      screenshotOf(PNG_BASE64),
    )
    await beforeModel(computer, 'b')

    await expect(computer.execute(TYPE, 'call_3', 'a')).rejects.toThrow(
      NOT_EXECUTED,
    )
  })

  it('calls create again after it rejects', async () => {
    let isBroken = true
    const { factory, created } = createFactory({ failCreate: () => isBroken })
    const computer = setupWith(factory)

    await expect(computer.execute(CLICK, 'call_1', 'a')).rejects.toThrow(
      'create failed',
    )
    isBroken = false
    await beforeModel(computer, 'a')

    await expect(computer.execute(CLICK, 'call_2', 'a')).resolves.toEqual(
      screenshotOf(PNG_BASE64),
    )
    expect(created).toEqual(['a', 'a'])
  })
})

describe('createComputerUse close', () => {
  it('closes the machine of one thread with close(threadId)', async () => {
    const { factory, created, closed } = createFactory()
    const computer = setupWith(factory)
    await computer.execute(CLICK, 'call_1', 'a')
    await computer.execute(CLICK, 'call_2', 'b')

    await computer.close('a')
    await computer.execute(CLICK, 'call_3', 'a')

    expect(closed).toEqual(['a'])
    expect(created).toEqual(['a', 'b', 'a'])
  })

  it('closes every thread, then the factory, with close()', async () => {
    const { factory, closed } = createFactory()
    const computer = setupWith(factory)
    await computer.execute(CLICK, 'call_1', 'a')
    await computer.execute(CLICK, 'call_2', 'b')

    await computer.close()

    expect(closed).toEqual(['a', 'b', 'factory'])
  })

  it('closes the factory when a thread close fails, then throws', async () => {
    const { factory, closed } = createFactory()
    const create = factory.create
    factory.create = async (context) => {
      const driver = await create(context)
      if (context.threadId === 'a') {
        driver.close = async () => {
          throw new Error('close failed')
        }
      }
      return driver
    }
    const computer = setupWith(factory)
    await computer.execute(CLICK, 'call_1', 'a')
    await computer.execute(CLICK, 'call_2', 'b')

    await expect(computer.close()).rejects.toThrow('close failed')
    expect(closed).toEqual(['b', 'factory'])
  })

  it('does not throw for a closed or an unknown thread', async () => {
    const { factory, closed } = createFactory()
    const computer = setupWith(factory)
    await computer.execute(CLICK, 'call_1', 'a')

    await computer.close('a')
    await computer.close('a')
    await computer.close('unknown')

    expect(closed).toEqual(['a'])
  })

  it('waits for the running action before it closes the thread', async () => {
    const { gate, open } = createGate()
    const { factory, closed, machines } = createFactory({ clickGate: gate })
    const computer = setupWith(factory)
    const result = computer.execute(CLICK, 'call_1', 'a')
    await vi.waitFor(() => expect(machines.get('a')).toEqual(['click:start']))

    const closing = computer.close('a')
    await settle()
    expect(closed).toEqual([])
    open()
    await closing

    expect(closed).toEqual(['a'])
    await expect(result).resolves.toEqual(screenshotOf(PNG_BASE64))
    expect(machines.get('a')).toEqual([
      'click:start',
      'click:end',
      'screenshot',
    ])
  })

  it('never closes a driver that the app passed in', async () => {
    vi.useFakeTimers()
    let isBroken = true
    const computer = setup({ idleTimeout: 1000, failClick: () => isBroken })
    await expect(computer.execute(CLICK, 'call_1')).rejects.toThrow(
      'click failed',
    )
    isBroken = false

    await vi.advanceTimersByTimeAsync(1000)
    const next = computer.execute(TYPE, 'call_2')
    await vi.advanceTimersByTimeAsync(0)
    await computer.close(THREAD)
    await computer.close()

    // The idle timeout dropped the failed turn of the thread.
    await expect(next).resolves.toEqual(screenshotOf(PNG_BASE64))
    expect(computer.calls).not.toContain('close')
  })
})

describe('createComputerUse idle timeout', () => {
  it('closes and drops a thread after idleTimeout', async () => {
    vi.useFakeTimers()
    const { factory, created, closed } = createFactory()
    const computer = setupWith(factory, { idleTimeout: 1000 })
    const first = computer.execute(CLICK, 'call_1', 'a')
    await vi.advanceTimersByTimeAsync(0)
    await first

    await vi.advanceTimersByTimeAsync(999)
    expect(closed).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(closed).toEqual(['a'])

    const second = computer.execute(CLICK, 'call_2', 'a')
    await vi.advanceTimersByTimeAsync(0)
    await second
    expect(created).toEqual(['a', 'a'])
  })

  it('starts the idle time only after a long action ends', async () => {
    vi.useFakeTimers()
    const { gate, open } = createGate()
    const { factory, closed } = createFactory({ clickGate: gate })
    const computer = setupWith(factory, { idleTimeout: 1000 })
    const result = computer.execute(CLICK, 'call_1', 'a')

    await vi.advanceTimersByTimeAsync(5000)
    expect(closed).toEqual([])
    open()
    await vi.advanceTimersByTimeAsync(0)
    await result
    await vi.advanceTimersByTimeAsync(999)
    expect(closed).toEqual([])
    await vi.advanceTimersByTimeAsync(1)

    expect(closed).toEqual(['a'])
  })

  it('logs a close error when the idle timeout closes a thread', async () => {
    vi.useFakeTimers()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { factory, closed } = createFactory({ failClose: () => true })
    const computer = setupWith(factory, { idleTimeout: 1000 })
    const first = computer.execute(CLICK, 'call_1', 'a')
    await vi.advanceTimersByTimeAsync(0)
    await first

    await vi.advanceTimersByTimeAsync(1000)

    expect(closed).toEqual(['a'])
    expect(error).toHaveBeenCalledWith(
      'Failed to close the idle computer thread a.',
      expect.any(Error),
    )
    error.mockRestore()
  })

  it('never closes a thread with idleTimeout false', async () => {
    vi.useFakeTimers()
    const { factory, created, closed } = createFactory()
    const computer = setupWith(factory, { idleTimeout: false })
    const first = computer.execute(CLICK, 'call_1', 'a')
    await vi.advanceTimersByTimeAsync(0)
    await first

    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000)
    const second = computer.execute(CLICK, 'call_2', 'a')
    await vi.advanceTimersByTimeAsync(0)
    await second

    expect(closed).toEqual([])
    expect(created).toEqual(['a'])
  })
})

describe('createComputerUse navigate', () => {
  it('has no navigate tool for a driver without navigate', () => {
    const { tools } = setup()

    expect(tools.map((tool) => tool.name)).toEqual(['computer'])
  })

  it('has a navigate tool for a factory that can navigate', () => {
    const { factory } = createFactory({ navigate: true })
    const { tools } = setupWith(factory)

    expect(tools.map((tool) => tool.name)).toEqual(['computer', 'navigate'])
  })

  it('goes to the URL on the machine of the thread and returns a screenshot', async () => {
    const { factory, machines } = createFactory({ navigate: true })
    const computer = setupWith(factory)

    await expect(
      computer.navigate('https://tanstack.com', 'a'),
    ).resolves.toEqual(screenshotOf(PNG_BASE64))
    expect(machines.get('a')).toEqual([
      'navigate:https://tanstack.com',
      'screenshot',
    ])
  })

  it('asks for a full URL when the URL has no scheme', async () => {
    const computer = setup({ navigate: true })

    await expect(computer.navigate('tanstack.com')).rejects.toThrow(FULL_URL)
    expect(computer.calls).toEqual([])
  })

  it.each(['file:///etc/passwd', 'javascript:alert(1)'])(
    'refuses %s',
    async (url) => {
      const computer = setup({ navigate: true })

      await expect(computer.navigate(url)).rejects.toThrow(FULL_URL)
      expect(computer.calls).toEqual([])
    },
  )

  it('stops the turn after a refused navigate', async () => {
    const computer = setup({ navigate: true })

    await expect(computer.navigate('file:///etc/passwd')).rejects.toThrow(
      FULL_URL,
    )

    await expect(computer.execute(CLICK)).rejects.toThrow(NOT_EXECUTED)
  })

  it('fails when the factory says navigate but its driver has none', async () => {
    const { factory } = createFactory()
    const computer = setupWith({
      ...factory,
      capabilities: { ...factory.capabilities, navigate: true },
    })

    await expect(computer.navigate('https://tanstack.com')).rejects.toThrow(
      'no navigate method',
    )
  })
})

describe('driver factory signal', () => {
  it('passes the abort signal of the tool call to create()', async () => {
    const signals: Array<AbortSignal | undefined> = []
    const factory: ComputerDriverFactory = {
      display: { width: 1280, height: 800 },
      environment: 'linux',
      capabilities: { zoom: false, cursorPosition: false, navigate: false },
      async create({ signal }) {
        signals.push(signal)
        return createDriver().driver
      },
    }
    const [computerTool] = createComputerUse({
      driver: factory,
      screenshotDelay: 0,
    }).tools
    const controller = new AbortController()
    await computerTool.execute!(CLICK, {
      toolCallId: 'call_1',
      threadId: THREAD,
      abortSignal: controller.signal,
      emitCustomEvent() {},
    })
    expect(signals).toEqual([controller.signal])
  })
})

describe('tool call signal', () => {
  it('stops the screenshot wait and takes no screenshot when the call aborts', async () => {
    const { driver, calls } = createDriver()
    const [computerTool] = createComputerUse({
      driver,
      screenshotDelay: 60_000,
    }).tools
    const controller = new AbortController()
    const result = computerTool.execute!(CLICK, {
      toolCallId: 'call_1',
      threadId: THREAD,
      abortSignal: controller.signal,
      emitCustomEvent() {},
    })
    await vi.waitFor(() => expect(calls).toContain('click:end'))
    controller.abort(new Error('stopped'))
    await expect(result).rejects.toThrow('stopped')
    expect(calls).not.toContain('screenshot')
  })

  it('gives the signal to navigate', async () => {
    const { driver } = createDriver({ navigate: true })
    const navigate = vi.fn(async () => {})
    driver.navigate = navigate
    const [, navigateTool] = createComputerUse({
      driver,
      screenshotDelay: 0,
    }).tools
    const controller = new AbortController()
    if (navigateTool?.name !== 'navigate') throw new Error('Missing navigate')
    await navigateTool.execute!(
      { url: 'https://tanstack.com' },
      {
        toolCallId: 'call_nav',
        threadId: THREAD,
        abortSignal: controller.signal,
        emitCustomEvent() {},
      },
    )
    expect(navigate).toHaveBeenCalledWith('https://tanstack.com', {
      signal: controller.signal,
    })
  })
})

describe('the abort signal of a computer action', () => {
  /** Run the computer tool as `chat()` does, with `signal`. */
  function executeWith(
    computer: Computer,
    input: unknown,
    toolCallId: string,
    signal: AbortSignal,
  ) {
    const [computerTool] = computer.tools
    if (computerTool.name !== 'computer' || !computerTool.execute)
      throw new Error('Missing computer tool.')
    return computerTool.execute(input, {
      toolCallId,
      threadId: THREAD,
      abortSignal: signal,
      emitCustomEvent() {},
    })
  }

  it('does not run a queued action after its call aborts', async () => {
    const { gate, open } = createGate()
    const computer = setup({ clickGate: gate })
    const first = computer.execute(CLICK, 'call_1')
    const abort = new AbortController()
    const queued = executeWith(computer, TYPE, 'call_2', abort.signal)
    abort.abort()
    open()

    await first
    await expect(queued).rejects.toThrow()
    expect(computer.calls).not.toContain('type')
  })

  it('ends a wait when its call aborts', async () => {
    const computer = setup()
    const abort = new AbortController()
    const waiting = executeWith(
      computer,
      { action: { type: 'wait' } },
      'call_1',
      abort.signal,
    )
    setTimeout(() => abort.abort(), 10)
    const started = Date.now()

    await expect(waiting).rejects.toThrow()
    expect(Date.now() - started).toBeLessThan(1000)
  })

  it('does not run an action when its call aborts while the machine starts', async () => {
    const abort = new AbortController()
    const { factory, machines } = createFactory({
      // `create` runs while the machine starts: abort the call there.
      failCreate: () => {
        abort.abort()
        return false
      },
    })
    const computer = setupWith(factory)

    await expect(
      executeWith(computer, CLICK, 'call_1', abort.signal),
    ).rejects.toThrow()
    expect(machines.get(THREAD)).toEqual([])
  })

  it('does not navigate when its call aborts while the machine starts', async () => {
    const abort = new AbortController()
    const { factory, machines } = createFactory({
      navigate: true,
      // `create` runs while the machine starts: abort the call there.
      failCreate: () => {
        abort.abort()
        return false
      },
    })
    const [, navigateTool] = setupWith(factory).tools
    if (navigateTool?.name !== 'navigate' || !navigateTool.execute)
      throw new Error('There is no navigate tool.')

    await expect(
      Promise.resolve(
        navigateTool.execute(
          { url: 'https://tanstack.com' },
          {
            toolCallId: 'call_nav',
            threadId: THREAD,
            abortSignal: abort.signal,
            emitCustomEvent() {},
          },
        ),
      ),
    ).rejects.toThrow()
    expect(machines.get(THREAD)).toEqual([])
  })

  it('ends the screenshot wait after an action when its call aborts', async () => {
    const { driver, calls } = createDriver()
    const computer = setupWith(driver, { screenshotDelay: 5000 })
    const abort = new AbortController()
    const running = executeWith(computer, CLICK, 'call_1', abort.signal)
    await vi.waitFor(() => expect(calls).toContain('click:end'))
    const started = Date.now()
    abort.abort()

    await expect(running).rejects.toThrow()
    expect(Date.now() - started).toBeLessThan(1000)
    expect(calls).not.toContain('screenshot')
  })
})

describe('createComputerUse actionResolver', () => {
  /** The conversation after one screenshot of the computer tool. */
  function withScreenshot(id: string): Array<ModelMessage> {
    return [
      { role: 'user', content: 'Click the button.' },
      { role: 'assistant', content: null, toolCalls: [toolCall(id, TYPE)] },
      {
        role: 'tool',
        toolCallId: id,
        content: [
          {
            type: 'image',
            source: { type: 'data', value: PNG_BASE64, mimeType: 'image/png' },
          },
        ],
      },
    ]
  }
  const afterScreenshot = withScreenshot('call_1')

  /** A resolver that always returns `action` and counts its calls. */
  function resolverOf(action: ResolvedAction | undefined) {
    const frames: Array<Uint8Array | undefined> = []
    const resolver: ActionResolver = ({ frame }) => {
      frames.push(frame)
      return action
    }
    return { resolver, frames }
  }

  function modelCall(
    computer: Computer,
    messages: Array<ModelMessage> = afterScreenshot,
    iteration = 0,
    runId = 'run',
  ) {
    return computer.middleware.onBeforeModelCall?.(
      { ...createContext('modelStream', messages), iteration, runId },
      { messages, tools: computer.tools },
    )
  }

  it('answers a turn with the action as an OpenAI computer call', async () => {
    const { resolver } = resolverOf({ type: 'click', x: 10, y: 20 })
    const computer = setup({ actionResolver: resolver })

    expect(await modelCall(computer)).toEqual({
      toolCalls: [
        {
          name: 'computer',
          input: {
            actions: [{ type: 'click', button: 'left', x: 10, y: 20 }],
            pending_safety_checks: [],
          },
          metadata: {
            openaiUserTool: 'computer',
            itemId: expect.stringMatching(/^cu_/),
          },
        },
      ],
    })
  })

  it('gives no frame on the first turn, then the latest screenshot', async () => {
    const { resolver, frames } = resolverOf(undefined)
    const computer = setup({ actionResolver: resolver })

    await modelCall(computer, [{ role: 'user', content: 'Start.' }])
    await modelCall(computer)
    expect(frames).toEqual([undefined, PNG_BYTES])
  })

  it('gives the turn after a page change to the model', async () => {
    const { resolver, frames } = resolverOf({ type: 'click', x: 1, y: 2 })
    const computer = setup({ actionResolver: resolver })

    const turns = [
      await modelCall(computer, afterScreenshot, 0),
      await modelCall(computer, afterScreenshot, 1),
      await modelCall(computer, afterScreenshot, 2),
    ]
    expect(turns.map(Boolean)).toEqual([true, false, true])
    expect(frames).toHaveLength(2)
  })

  it('bounds consecutive actions and keeps review on retry', async () => {
    const { resolver } = resolverOf({ type: 'click', x: 1, y: 2 })
    const computer = setup({ actionResolver: resolver, maxResolvedActions: 2 })
    const turns = []
    for (const i of [0, 1, 2, 2, 3]) {
      turns.push(await modelCall(computer, withScreenshot('call_' + i), i))
    }
    expect(turns.map(Boolean)).toEqual([true, true, false, false, true])
  })

  it('requires a new result before the second action', async () => {
    const { resolver } = resolverOf({ type: 'click', x: 1, y: 2 })
    const computer = setup({ actionResolver: resolver, maxResolvedActions: 2 })
    expect(await modelCall(computer)).toBeTruthy()
    expect(await modelCall(computer, afterScreenshot, 1)).toBeUndefined()
  })

  it('hands a failed action to the model instead of reusing an old image', async () => {
    const { resolver, frames } = resolverOf({ type: 'click', x: 1, y: 2 })
    const computer = setup({ actionResolver: resolver, maxResolvedActions: 2 })
    await modelCall(computer)
    expect(
      await modelCall(
        computer,
        [
          ...afterScreenshot,
          { role: 'tool', toolCallId: 'call_2', content: 'failed' },
        ],
        1,
      ),
    ).toBeUndefined()
    expect(frames).toHaveLength(1)
  })

  it('rejects an invalid action limit', () => {
    for (const maxResolvedActions of [0, -1, 1.5, NaN, Infinity]) {
      expect(() => setup({ maxResolvedActions })).toThrow('maxResolvedActions')
    }
  })

  it('keeps a failed model review for a retry, then releases it', async () => {
    const { resolver } = resolverOf({ type: 'click', x: 1, y: 2 })
    const computer = setup({ actionResolver: resolver })

    expect(await modelCall(computer, afterScreenshot, 0)).toBeTruthy()
    expect(await modelCall(computer, afterScreenshot, 1)).toBeUndefined()
    expect(await modelCall(computer, afterScreenshot, 1)).toBeUndefined()
    expect(await modelCall(computer, afterScreenshot, 0, 'run-2')).toBeTruthy()
  })

  it('lets the model take a turn after maxResolvedTurns in a row', async () => {
    const { resolver } = resolverOf({ type: 'screenshot' })
    const computer = setup({ actionResolver: resolver, maxResolvedTurns: 2 })

    const turns = []
    for (let turn = 0; turn < 4; turn++) {
      turns.push(await modelCall(computer, afterScreenshot, turn))
    }
    expect(turns.map(Boolean)).toEqual([true, true, false, true])
  })

  it('keeps the thread open while the action resolver runs', async () => {
    vi.useFakeTimers()
    const { gate, open } = createGate()
    const { factory, closed } = createFactory()
    const computer = setupWith(factory, {
      idleTimeout: 1000,
      actionResolver: async () => {
        await gate
        return undefined
      },
    })
    const first = computer.execute(CLICK, 'call_1', THREAD)
    await vi.advanceTimersByTimeAsync(0)
    await first

    const pending = modelCall(computer)
    await vi.advanceTimersByTimeAsync(0)
    await vi.advanceTimersByTimeAsync(5000)
    expect(closed).toEqual([])
    open()
    await pending
    await vi.advanceTimersByTimeAsync(999)
    expect(closed).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(closed).toEqual([THREAD])
  })

  it('takes a fresh screenshot on the machine of the thread', async () => {
    let fresh: Uint8Array | undefined
    const { driver, calls } = createDriver({ screenshot: ZOOM_BYTES })
    const computer = setupWith(driver, {
      actionResolver: async ({ screenshot }) => {
        fresh = await screenshot()
        return undefined
      },
    })

    expect(await modelCall(computer)).toBe(undefined)
    expect(fresh).toEqual(ZOOM_BYTES)
    expect(calls).toEqual(['screenshot'])
  })

  it('refuses a resolver screenshot after the thread closes', async () => {
    const { driver, calls } = createDriver()
    let error: unknown
    const computer = setupWith(driver, {
      actionResolver: async ({ screenshot }) => {
        await computer.close(THREAD)
        error = await screenshot().catch((cause: unknown) => cause)
        return undefined
      },
    })

    await modelCall(computer)
    expect(error).toEqual(new Error('The computer thread closed.'))
    expect(calls).toEqual([])
  })

  it('fails the model call when the resolver throws', async () => {
    const computer = setup({
      actionResolver: () => {
        throw new Error('resolver failed')
      },
    })

    await expect(modelCall(computer)).rejects.toThrow('resolver failed')
  })

  it('lets the model take every turn without a resolver', async () => {
    expect(await modelCall(setup())).toBe(undefined)
  })

  it('gives the latest screenshot stored as a url data image', async () => {
    const { resolver, frames } = resolverOf(undefined)
    const computer = setup({ actionResolver: resolver })

    await modelCall(computer, [
      { role: 'user', content: 'Click the button.' },
      {
        role: 'assistant',
        content: null,
        toolCalls: [toolCall('call_1', TYPE)],
      },
      {
        role: 'tool',
        toolCallId: 'call_1',
        content: [
          {
            type: 'image',
            source: {
              type: 'url',
              value: `data:image/png;base64,${PNG_BASE64}`,
              mimeType: 'image/png',
            },
          },
        ],
      },
    ])
    expect(frames).toEqual([PNG_BYTES])
  })

  it('skips zoom crops and images from other tools', async () => {
    const { resolver, frames } = resolverOf(undefined)
    const computer = setup({ actionResolver: resolver })
    const zoom = toolCall('call_zoom', {
      action: 'zoom',
      region: [0, 0, 10, 10],
    })
    const other = toolCall('call_other', {}, 'search')

    await modelCall(computer, [
      { role: 'user', content: 'Click the button.' },
      {
        role: 'assistant',
        content: null,
        toolCalls: [toolCall('call_1', TYPE), zoom, other],
      },
      {
        role: 'tool',
        toolCallId: 'call_1',
        content: [
          {
            type: 'image',
            source: { type: 'data', value: PNG_BASE64, mimeType: 'image/png' },
          },
        ],
      },
      {
        role: 'tool',
        toolCallId: 'call_zoom',
        content: [
          {
            type: 'image',
            source: { type: 'data', value: ZOOM_BASE64, mimeType: 'image/png' },
          },
        ],
      },
      {
        role: 'tool',
        toolCallId: 'call_other',
        content: [
          {
            type: 'image',
            source: { type: 'data', value: ZOOM_BASE64, mimeType: 'image/png' },
          },
        ],
      },
    ])
    expect(frames).toEqual([PNG_BYTES])
  })

  it('does not skip a resolved action when a resolver screenshot fails', async () => {
    let failed = false
    const { driver, calls } = createDriver()
    const take = driver.screenshot
    driver.screenshot = async () => {
      if (!failed) {
        failed = true
        throw new Error('capture failed')
      }
      return take()
    }
    const computer = setupWith(driver, {
      actionResolver: async ({ screenshot }) => {
        try {
          await screenshot()
        } catch {
          return { type: 'click', x: 10, y: 20 }
        }
        return undefined
      },
    })

    expect(await modelCall(computer)).toMatchObject({
      toolCalls: [{ name: 'computer' }],
    })
    await expect(computer.execute(CLICK)).resolves.toEqual(
      screenshotOf(PNG_BASE64),
    )
    expect(calls).toEqual(['click:start', 'click:end', 'screenshot'])
  })
})

describe('runPlan', () => {
  const button = {
    id: 1,
    role: 'button',
    name: 'Next',
    actions: ['press'],
    focused: false,
  } as const
  const step = { type: 'press', id: 1 } as const
  const options = {
    plan: () => [step, step],
    allow: () => true,
    verify: () => true,
  }
  function controls() {
    const { driver, calls } = createDriver()
    const observe = vi.fn<ControlSession['observe']>(async () => [button])
    const perform = vi.fn<ControlSession['perform']>(async () => true)
    driver.controls = { observe, perform, close: vi.fn() }
    return { ...setupWith(driver), calls, observe, perform }
  }

  it('runs a streamed step before requesting the next and queues other computer tools', async () => {
    const { runPlan, perform, calls, execute } = controls()
    const gate = createGate()
    const started = createGate()
    const result = runPlan({
      ...options,
      plan: streamControlPlan('Go', async function* (prompt) {
        expect(prompt).toContain('Next')
        yield {
          type: EventType.TEXT_MESSAGE_CONTENT as const,
          messageId: '1',
          delta: '{"type":"pr',
        }
        expect(perform).not.toHaveBeenCalled()
        yield {
          type: EventType.TEXT_MESSAGE_CONTENT as const,
          messageId: '1',
          delta: 'ess","name":"Next"}\n',
        }
        expect(perform).toHaveBeenCalledWith(step, undefined, [button])
        started.open()
        await gate.gate
        yield {
          type: EventType.TEXT_MESSAGE_CONTENT as const,
          messageId: '1',
          delta: '{"type":"done"}',
        }
      }),
    })
    await started.gate
    const click = execute(CLICK)
    await Promise.resolve()
    expect(calls).toEqual([])
    gate.open()
    expect(await result).toEqual({ status: 'verified', completed: 1 })
    await click
    expect(calls).toEqual(['click:start', 'click:end', 'screenshot'])
  })

  it('halts on a malformed or incomplete plan without retrying the prefix', async () => {
    for (const suffix of [
      '',
      'bad\n',
      '{"type":"press","name":"Next","extra":1}\n',
      '{"type":"stop"}\n',
    ]) {
      const { runPlan, perform } = controls()
      const verify = vi.fn(() => true)
      const plan = streamControlPlan('Go', async function* () {
        yield {
          type: EventType.TEXT_MESSAGE_CONTENT as const,
          messageId: '1',
          delta: '{"type":"press","name":"Next"}\n' + suffix,
        }
      })
      expect(await runPlan({ ...options, plan, verify })).toEqual({
        status: 'unverified',
        completed: 1,
      })
      expect(perform).toHaveBeenCalledTimes(1)
      expect(verify).not.toHaveBeenCalled()
    }
  })

  it('accepts complete quoted names only in a press-only plan', async () => {
    const { runPlan, observe, perform } = controls()
    const plan = streamControlPlan('Go', async function* () {
      for (const delta of ['"Ne', 'xt"\n{"type":"done"}']) {
        yield {
          type: EventType.TEXT_MESSAGE_CONTENT as const,
          messageId: '1',
          delta,
        }
      }
    })
    expect(await runPlan({ ...options, plan })).toEqual({
      status: 'verified',
      completed: 1,
    })
    expect(perform).toHaveBeenCalledExactlyOnceWith(step, undefined, [button])
    observe.mockResolvedValue([
      button,
      { ...button, id: 2, name: 'Draft', actions: ['fill'] },
    ])
    expect(await runPlan({ ...options, plan })).toEqual({
      status: 'unverified',
      completed: 0,
    })
    expect(perform).toHaveBeenCalledTimes(1)
  })

  function predicted(...chunks: Array<string>) {
    return streamControlPlan('Follow the steps', async function* () {
      for (const delta of chunks) {
        yield {
          type: EventType.TEXT_MESSAGE_CONTENT as const,
          messageId: '1',
          delta,
        }
      }
    })
  }

  it('checks each predicted press and stops the batch at a failed check or action limit', async () => {
    const { runPlan, perform } = controls()
    const plan = predicted('["Next","Ne', 'xt","Next"]\n{"type":"done"}')
    const verifyStep = vi
      .fn()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)
    expect(await runPlan({ ...options, plan, verifyStep })).toEqual({
      status: 'changed',
      completed: 2,
    })
    expect(perform).toHaveBeenCalledTimes(2)
    expect(await runPlan({ ...options, plan, maxActions: 1 })).toEqual({
      status: 'limit',
      completed: 1,
    })
    expect(perform).toHaveBeenCalledTimes(3)
  })

  it('authorizes the current sibling values after a planner pauses', async () => {
    const { runPlan, observe, perform } = controls()
    let value = 'Draft'
    observe.mockImplementation(async () => [
      button,
      { ...button, id: 2, name: 'Title', actions: ['fill'], value },
    ])
    const result = await runPlan({
      ...options,
      plan: async function* () {
        yield step
        value = 'Other'
        yield step
      },
      allow: (_, __, controls) => controls[1]?.value === 'Draft',
    })
    expect(result).toEqual({ status: 'denied', completed: 1 })
    expect(perform).toHaveBeenCalledOnce()
  })

  it('rejects a malformed or unknown press anywhere in the prediction before acting', async () => {
    const { runPlan, perform } = controls()
    for (const row of [
      '[]',
      '["Next",1]',
      '["Next","Missing"]',
      '["Next"',
      JSON.stringify(Array(9).fill('Next')),
    ]) {
      expect(
        await runPlan({
          ...options,
          plan: predicted(row + '\n{"type":"done"}'),
        }),
      ).toEqual({
        status: 'unverified',
        completed: 0,
      })
    }
    expect(perform).not.toHaveBeenCalled()
  })

  it('validates compact actions before resolving exact labels and numeric ids', async () => {
    const { runPlan, observe, perform } = controls()
    observe.mockResolvedValue([
      { ...button, name: 'Italic', actions: ['select'] },
      { ...button, id: 2, name: '', actions: ['insert'] },
    ])
    for (const row of [
      '["select","Italic",1]',
      '["insert",2]',
      '["press",1,0]',
      '["insert",2,""]',
      '[["select","Italic",true],["insert",2,false]]',
      '[["select","Italic",true],null]',
    ]) {
      expect(
        (await runPlan({ ...options, plan: predicted(row + '\n') })).status,
      ).toBe('unverified')
    }
    expect(perform).not.toHaveBeenCalled()
    const plan = predicted(
      '["select","Italic",true]\n["insert",2,"a',
      '\\nb"]\n{"type":"done"}',
    )
    expect(await runPlan({ ...options, plan })).toEqual({
      status: 'verified',
      completed: 2,
    })
    expect(perform.mock.calls.map(([action]) => action)).toEqual([
      { type: 'select', id: 1, selected: true },
      { type: 'insert', id: 2, text: 'a\nb' },
    ])
    perform.mockClear()
    const grouped = predicted(
      '[["select","Italic",true],["insert",2,"Hello"]]\n{"type":"done"}',
    )
    expect(
      await runPlan({
        ...options,
        plan: grouped,
        allow: (action) => action.type !== 'insert',
      }),
    ).toEqual({
      status: 'denied',
      completed: 1,
    })
    expect(perform).toHaveBeenCalledExactlyOnceWith(
      { type: 'select', id: 1, selected: true },
      undefined,
      expect.any(Array),
    )
  })

  it('accepts an explicit streamed id only when the prompt shows it', async () => {
    const { runPlan, observe, perform } = controls()
    const allow = vi.fn(() => true)
    const plan = predicted('{"type":"press","id":1}\n{"type":"done"}')
    expect(await runPlan({ ...options, plan, allow })).toEqual({
      status: 'unverified',
      completed: 0,
    })
    expect(allow).not.toHaveBeenCalled()
    expect(perform).not.toHaveBeenCalled()

    const duplicates = [button, { ...button, id: 2 }]
    observe.mockResolvedValue(duplicates)
    expect(await runPlan({ ...options, plan, allow })).toEqual({
      status: 'verified',
      completed: 1,
    })
    expect(perform).toHaveBeenCalledExactlyOnceWith(step, undefined, duplicates)
  })

  it('uses a unique digit label in a mixed tuple and rejects hidden ids before acting', async () => {
    const { runPlan, observe, perform } = controls()
    observe.mockResolvedValue([
      button,
      { ...button, id: 8, name: '1' },
      { ...button, id: 3, name: 'Display', actions: [] },
    ])
    for (const row of [
      '[["press","Next"],["press",8]]',
      '{"type":"press","id":1}',
    ]) {
      const plan = predicted(row + '\n{"type":"done"}')
      expect(await runPlan({ ...options, plan })).toEqual({
        status: 'unverified',
        completed: 0,
      })
    }
    expect(perform).not.toHaveBeenCalled()
    const digit = predicted('["press",1]\n{"type":"done"}')
    expect(await runPlan({ ...options, plan: digit })).toEqual({
      status: 'verified',
      completed: 1,
    })
    expect(perform).toHaveBeenCalledExactlyOnceWith(
      { type: 'press', id: 8 },
      undefined,
      expect.any(Array),
    )
  })

  it('keeps a shown id when another control has that digit as its name', async () => {
    const { runPlan, observe, perform } = controls()
    observe.mockResolvedValue([
      button,
      { ...button, id: 2 },
      { ...button, id: 8, name: '1' },
    ])
    expect(
      await runPlan({
        ...options,
        plan: predicted('["press",1]\n{"type":"done"}'),
      }),
    ).toEqual({ status: 'verified', completed: 1 })
    expect(perform).toHaveBeenCalledExactlyOnceWith(
      { type: 'press', id: 1 },
      undefined,
      expect.any(Array),
    )
  })

  it('resolves a numeric label locally and checks the effect before the next step', async () => {
    const { runPlan, observe, perform } = controls()
    const digit = { ...button, id: 8, name: '1' }
    const display = {
      ...button,
      id: 3,
      name: 'Display',
      value: '0',
      actions: [],
    }
    observe
      .mockResolvedValueOnce([button, digit, display])
      .mockResolvedValueOnce([button, digit, display])
      .mockResolvedValue([button, digit, { ...display, value: '1' }])
    const verifyStep = vi.fn(() => false)
    const fallback = vi.fn(() => [step])
    const result = await runPlan({
      ...options,
      verifyStep,
      fallback,
      allowResume: () => true,
      plan: streamControlPlan('Enter 1 twice', async function* () {
        yield {
          type: EventType.TEXT_MESSAGE_CONTENT as const,
          messageId: '1',
          delta:
            '{"type":"press","name":"1"}\n{"type":"press","name":"1"}\n{"type":"done"}',
        }
      }),
    })
    expect(result).toEqual({ status: 'changed', completed: 1 })
    expect(perform).toHaveBeenCalledExactlyOnceWith(
      { type: 'press', id: 8 },
      undefined,
      expect.any(Array),
    )
    expect(verifyStep).toHaveBeenCalledWith(
      { type: 'press', id: 8 },
      [button, digit, display],
      [button, digit, { ...display, value: '1' }],
    )
    expect(fallback).not.toHaveBeenCalled()
  })

  it('hands an ambiguous name to one fallback on a fresh observation', async () => {
    const { runPlan, observe, perform } = controls()
    const other = { ...button, id: 2 }
    observe.mockResolvedValueOnce([button, other]).mockResolvedValue([other])
    const fallback = vi.fn(() => [{ type: 'press', name: 'Next' } as const])
    expect(
      await runPlan({
        ...options,
        plan: () => [{ type: 'press', name: 'Next' }],
        fallback,
      }),
    ).toEqual({ status: 'verified', completed: 1 })
    expect(fallback).toHaveBeenCalledExactlyOnceWith([other], [], undefined)
    expect(perform).toHaveBeenCalledExactlyOnceWith(
      { type: 'press', id: 2 },
      undefined,
      expect.any(Array),
    )
    observe.mockResolvedValue([button, other])
    const ambiguous = () => [{ type: 'press', name: 'Next' } as const]
    expect(
      await runPlan({ ...options, plan: ambiguous, fallback: ambiguous }),
    ).toEqual({ status: 'unverified', completed: 0 })
    expect(perform).toHaveBeenCalledTimes(1)
  })

  it('never lets a fallback bypass denial, cancellation or a changed target', async () => {
    const { runPlan, observe, perform } = controls()
    const fallback = vi.fn(() => [step])
    const opts = {
      ...options,
      fallback,
      allowResume: () => true,
      verifyStep: () => true,
    }
    expect((await runPlan({ ...opts, allow: () => false })).status).toBe(
      'denied',
    )
    const controller = new AbortController()
    await expect(
      runPlan({
        ...opts,
        signal: controller.signal,
        plan: async function* () {
          controller.abort()
          yield null
        },
      }),
    ).rejects.toThrow()
    observe
      .mockResolvedValueOnce([button])
      .mockResolvedValueOnce([button])
      .mockResolvedValue([button, { ...button, id: 2 }])
    expect(
      await runPlan({
        ...opts,
        plan: () => [step, { type: 'press', name: 'Next' }],
      }),
    ).toEqual({ status: 'changed', completed: 1 })
    expect(perform).toHaveBeenCalledTimes(1)
    expect(fallback).not.toHaveBeenCalled()
  })

  it('requires explicit approval to resume a checked prefix and shares the limit', async () => {
    const { runPlan, perform } = controls()
    const fallback = vi.fn(() => [step, step])
    const interrupted = {
      ...options,
      fallback,
      maxActions: 2,
      plan: async function* () {
        yield step
        yield null
      },
    }
    const verifyStep = () => true
    const allowResume = () => true
    for (const checks of [
      { verifyStep },
      { allowResume },
      { verifyStep, allowResume: () => false },
    ]) {
      expect(await runPlan({ ...interrupted, ...checks })).toEqual({
        status: 'unverified',
        completed: 1,
      })
    }
    expect(fallback).not.toHaveBeenCalled()
    expect(await runPlan({ ...interrupted, verifyStep, allowResume })).toEqual({
      status: 'limit',
      completed: 2,
    })
    expect(fallback).toHaveBeenCalledExactlyOnceWith(
      [button],
      [step],
      undefined,
    )
    expect(perform).toHaveBeenCalledTimes(5)
  })

  it('checks live identity, denial, unsupported drivers, cancellation and the budget', async () => {
    const { runPlan, observe, perform } = controls()
    expect(await setup().runPlan(options)).toEqual({
      status: 'unavailable',
      completed: 0,
    })
    await expect(runPlan({ ...options, maxActions: 0 })).rejects.toThrow(
      'maxActions',
    )
    expect((await runPlan({ ...options, allow: () => false })).status).toBe(
      'denied',
    )
    const controller = new AbortController()
    await expect(
      runPlan({
        ...options,
        signal: controller.signal,
        allow: () => {
          controller.abort()
          return true
        },
      }),
    ).rejects.toThrow()
    observe.mockResolvedValueOnce([button, button])
    expect((await runPlan(options)).status).toBe('changed')
    expect(perform).not.toHaveBeenCalled()
    observe
      .mockResolvedValueOnce([button])
      .mockResolvedValueOnce([{ ...button, name: 'Delete' }])
    expect(await runPlan(options)).toEqual({ status: 'changed', completed: 0 })
    expect(await runPlan({ ...options, maxActions: 1 })).toEqual({
      status: 'limit',
      completed: 1,
    })
    perform.mockResolvedValueOnce(false)
    expect(await runPlan(options)).toEqual({ status: 'changed', completed: 0 })
    expect(perform).toHaveBeenCalledTimes(2)
  })

  it('reports applied actions if the stream disconnects', async () => {
    const { runPlan } = controls()
    const plan = streamControlPlan('Next', async function* () {
      yield {
        type: EventType.TEXT_MESSAGE_CONTENT as const,
        messageId: '1',
        delta: '{"type":"press","name":"Next"}\n',
      }
      throw new Error('offline')
    })
    expect(await runPlan({ ...options, plan })).toEqual({
      status: 'unverified',
      completed: 1,
    })
  })

  it('takes an image only when the host requests it for review', async () => {
    const { runPlan, calls } = controls()
    const result = await runPlan({
      ...options,
      verify: async (_, capture) => {
        expect(calls).toEqual([])
        expect(await capture()).toBe(PNG_BYTES)
        return false
      },
    })
    expect(result).toEqual({ status: 'unverified', completed: 2 })
    expect(calls).toEqual(['screenshot'])
  })
})

it('warms up a shared driver once when created', async () => {
  const { driver } = createDriver()
  driver.warmup = vi.fn()
  const computer = createComputerUse({ driver })
  expect(driver.warmup).toHaveBeenCalledOnce()
  await computer.close()
})

/** A 100 x 100 RGB PNG with one changed pixel at each point. */
function framePng(changed: Array<[number, number]> = [], value = 0) {
  const pixels = new Uint8Array(30000).fill(200)
  for (const [x, y] of changed) pixels[(y * 100 + x) * 3] = value
  const rows: Array<number> = []
  for (let y = 0; y < 100; y++)
    rows.push(0, ...pixels.subarray(y * 300, (y + 1) * 300))
  const chunk = (type: string, data: Uint8Array) => {
    const out = Buffer.alloc(12 + data.length)
    out.writeUInt32BE(data.length, 0)
    out.write(type, 4, 'latin1')
    out.set(data, 8)
    return out
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(100, 0)
  header.writeUInt32BE(100, 4)
  header.set([8, 2, 0, 0, 0], 8)
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk('IHDR', header),
      chunk('IDAT', deflateSync(Buffer.from(rows))),
      chunk('IEND', new Uint8Array()),
    ]),
  )
}

it('lets a menu bar change pass the guard but refuses pointer input there', async () => {
  let screen = framePng()
  const { driver, calls } = createDriver()
  driver.display = { width: 100, height: 100 }
  driver.screenshot = async () => screen
  driver.volatileRegions = [{ x: 0, y: 0, width: 100, height: 10 }]
  const computer = setupWith(driver, { guardScreenshots: true })
  const click = (x: number, y: number) => ({
    action: { type: 'click', x, y, button: 'left' },
  })
  await computer.execute({ action: { type: 'screenshot' } })
  // The clock changed. The page did not.
  screen = framePng([[50, 5]])
  await computer.execute(click(10, 20))
  screen = framePng([[60, 5]])
  expect(await computer.execute(click(50, 5))).toContainEqual({
    type: 'text',
    content: expect.stringContaining('did not run'),
  })
  // A new turn: a target in the page changed.
  await computer.execute({ action: { type: 'screenshot' } }, 'call_2', 'next')
  screen = framePng([
    [60, 5],
    [50, 50],
  ])
  expect(
    await computer.execute(click(10, 20), 'call_3', 'next'),
  ).toContainEqual({
    type: 'text',
    content: expect.stringContaining('did not run'),
  })
  expect(calls.filter((c) => c === 'click:start')).toHaveLength(1)
  await computer.close()
})

it("lets a change away from the target pass the 'target' guard", async () => {
  let screen = framePng()
  const { driver, calls } = createDriver()
  driver.display = { width: 100, height: 100 }
  driver.screenshot = async () => screen
  const computer = setupWith(driver, { guardScreenshots: 'target' })
  const click = (x: number, y: number) => ({
    action: { type: 'click', x, y, button: 'left' },
  })
  const refused = {
    type: 'text',
    content: expect.stringContaining('did not run'),
  }
  await computer.execute({ action: { type: 'screenshot' } })
  // A spinner turns far from the target.
  screen = framePng([[50, 50]])
  await computer.execute(click(10, 20), 'call_2')
  expect(calls.filter((c) => c === 'click:start')).toHaveLength(1)
  // The change is next to the target.
  screen = framePng()
  expect(await computer.execute(click(40, 40), 'call_3')).toContainEqual(
    refused,
  )
  expect(calls.filter((c) => c === 'click:start')).toHaveLength(1)
  screen = framePng([[50, 50]])
  await computer.execute(TYPE, 'call_4')
  expect(calls.filter((c) => c === 'type')).toHaveLength(1)
  // Another window covers the screen.
  const all = [0, 16, 32, 48, 64, 80, 96]
  screen = framePng(
    all.flatMap((x) => all.map((y): [number, number] => [x, y])),
  )
  expect(await computer.execute(TYPE, 'call_5')).toContainEqual(refused)
  expect(calls.filter((c) => c === 'type')).toHaveLength(1)
  await computer.close()
})

it('checks the cursor before a left button press into a changed area', async () => {
  let screen = framePng()
  let cursor = { x: 50, y: 50 }
  const { driver, calls } = createDriver()
  driver.display = { width: 100, height: 100 }
  driver.screenshot = async () => screen
  driver.cursorPosition = async () => cursor
  const computer = setupWith(driver, { guardScreenshots: 'target' })
  const down = { action: 'left_mouse_down' }
  const refused = {
    type: 'text',
    content: expect.stringContaining('did not run'),
  }
  await computer.execute({ action: { type: 'screenshot' } })
  screen = framePng([[50, 50]])
  expect(await computer.execute(down, 'call_2')).toContainEqual(refused)
  expect(calls.filter((c) => c === 'mouseDown')).toEqual([])
  screen = framePng([[90, 90]])
  cursor = { x: 10, y: 10 }
  await computer.execute(down, 'call_3')
  expect(calls.filter((c) => c === 'mouseDown')).toEqual(['mouseDown'])
  delete driver.cursorPosition
  await computer.execute({ action: { type: 'screenshot' } }, 'call_4', 'plain')
  screen = framePng([[50, 50]])
  await expect(computer.execute(down, 'call_5', 'plain')).rejects.toThrow(
    'cursorPosition',
  )
  expect(calls.filter((c) => c === 'mouseDown')).toEqual(['mouseDown'])
  await computer.close()
})

it('refuses a menu selection when a changed area is on screen', async () => {
  let screen = framePng()
  const { driver } = createDriver()
  driver.display = { width: 100, height: 100 }
  driver.screenshot = async () => screen
  const selectMenu = vi.fn(async () => true)
  driver.openControls = () => ({
    observe: async () => [],
    perform: async () => true,
    close() {},
    selectMenu,
  })
  driver.allowMenu = () => true
  const computer = createComputerUse({
    driver,
    screenshotDelay: 0,
    guardScreenshots: 'target',
  })
  const screenTool = computer.tools[0]
  const menu = computer.tools.find((tool) => tool.name === 'select_menu')
  if (screenTool?.name !== 'computer' || !screenTool.execute || !menu?.execute)
    throw new Error('Missing menu tool.')
  const call = { toolCallId: 'menu', threadId: THREAD, emitCustomEvent() {} }
  await screenTool.execute({ action: 'screenshot' }, call)
  screen = framePng([[50, 50]])
  await expect(
    menu.execute({ path: ['File', 'Export'] }, call),
  ).resolves.toContainEqual({
    type: 'text',
    content: expect.stringContaining('did not run'),
  })
  expect(selectMenu).not.toHaveBeenCalled()
  const next = { ...call, toolCallId: 'menu_2', threadId: 'plain' }
  screen = framePng()
  await screenTool.execute({ action: 'screenshot' }, next)
  screen = withByteChange(framePng())
  await menu.execute({ path: ['File', 'Export'] }, next)
  expect(selectMenu).toHaveBeenCalledOnce()
  await computer.close()
})

it('lets a clock in a volatile region pass a menu selection', async () => {
  let screen = framePng()
  const { driver } = createDriver()
  driver.display = { width: 100, height: 100 }
  driver.screenshot = async () => screen
  driver.volatileRegions = [{ x: 0, y: 0, width: 100, height: 10 }]
  const selectMenu = vi.fn(async () => true)
  driver.openControls = () => ({
    observe: async () => [],
    perform: async () => true,
    close() {},
    selectMenu,
  })
  driver.allowMenu = () => true
  const computer = createComputerUse({
    driver,
    screenshotDelay: 0,
    guardScreenshots: true,
  })
  const screenTool = computer.tools[0]
  const menu = computer.tools.find((tool) => tool.name === 'select_menu')
  if (screenTool?.name !== 'computer' || !screenTool.execute || !menu?.execute)
    throw new Error('Missing menu tool.')
  const call = { toolCallId: 'menu', threadId: THREAD, emitCustomEvent() {} }
  await screenTool.execute({ action: 'screenshot' }, call)
  screen = framePng([[50, 5]])
  await menu.execute({ path: ['File', 'Export'] }, call)
  expect(selectMenu).toHaveBeenCalledOnce()
  screen = framePng([[50, 50]])
  await expect(
    menu.execute(
      { path: ['File', 'Export'] },
      { ...call, toolCallId: 'menu_2' },
    ),
  ).resolves.toContainEqual({
    type: 'text',
    content: expect.stringContaining('did not run'),
  })
  expect(selectMenu).toHaveBeenCalledOnce()
  await computer.close()
})

/** Same pixels, different bytes, so the target guard sees no changed area. */
function withByteChange(png: Uint8Array) {
  const note = Buffer.alloc(16)
  note.writeUInt32BE(4, 0)
  note.write('tEXt', 4, 'latin1')
  note.write('note', 8, 'latin1')
  const end = png.length - 12
  return new Uint8Array(
    Buffer.concat([png.subarray(0, end), note, png.subarray(end)]),
  )
}

it('refuses a drag into a changed area before the button goes down', async () => {
  let screen = framePng()
  const { driver, calls } = createDriver()
  driver.display = { width: 100, height: 100 }
  driver.screenshot = async () => screen
  const computer = setupWith(driver, { guardScreenshots: 'target' })
  await computer.execute({ action: { type: 'screenshot' } })
  screen = framePng([[50, 50]])
  const drag = {
    action: {
      type: 'drag',
      path: [
        { x: 10, y: 10 },
        { x: 50, y: 50 },
      ],
    },
  }
  expect(await computer.execute(drag, 'call_2')).toContainEqual({
    type: 'text',
    content: expect.stringContaining('did not run'),
  })
  expect(calls.filter((c) => c.startsWith('mouse'))).toEqual([])
  await computer.close()
})

it('lets a color change of 2 levels pass the guard but not 3', async () => {
  let screen = framePng()
  const { driver, calls } = createDriver()
  driver.display = { width: 100, height: 100 }
  driver.screenshot = async () => screen
  const computer = setupWith(driver, { guardScreenshots: true })
  const click = { action: { type: 'click', x: 10, y: 20, button: 'left' } }
  await computer.execute({ action: { type: 'screenshot' } })
  // A window corner redrawn one or two levels lighter.
  screen = framePng([[99, 99]], 202)
  await computer.execute(click)
  expect(calls.filter((c) => c === 'click:start')).toHaveLength(1)
  await computer.execute({ action: { type: 'screenshot' } }, 'call_2')
  screen = framePng([[99, 99]], 205)
  expect(await computer.execute(click, 'call_3')).toContainEqual({
    type: 'text',
    content: expect.stringContaining('did not run'),
  })
  expect(calls.filter((c) => c === 'click:start')).toHaveLength(1)
  await computer.close()
})
