import { afterEach, describe, expect, it, vi } from 'vitest'
import { fakeText } from '@tanstack/ai/testing'
import { createHarnessHost, defineHarness } from '@tanstack/ai-harness'
import { mediaIdOf } from '@tanstack/ai-harness/media'
import { permissions } from '@tanstack/ai-harness/plugins'
import { memoryPersistence } from '@tanstack/ai-persistence'
import { computerUse, keepNewestScreenshots } from '../src/harness'
import type { ModelMessage, TextOptions } from '@tanstack/ai'
import type { FakeResponse } from '@tanstack/ai/testing'
import type { HarnessHost, HarnessSession } from '@tanstack/ai-harness'
import type { ActionResolver } from '../src/resolve-action'
import type { ComputerDriver } from '../src/types'

const PNG_BYTES = new Uint8Array([137, 80, 78, 71])
const PNG_BASE64 = 'iVBORw=='
const ZOOM_BYTES = new Uint8Array([1, 2, 3])
const CLICK = { action: { type: 'click', x: 10, y: 20, button: 'left' } }
const CHECK = { id: 'sc_1', code: 'malicious_instructions', message: 'Look.' }
const BATCHED =
  'Done. A later action of this turn returns the screenshot. If that action fails, take a screenshot.'

const hosts: Array<HarnessHost> = []
afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.close()))
})

/** A driver that counts its clicks. */
function createDriver() {
  const clicks: Array<string> = []
  const noop = async () => {}
  const driver: ComputerDriver = {
    display: { width: 1024, height: 768 },
    environment: 'browser',
    screenshot: async () => PNG_BYTES,
    click: async () => {
      clicks.push('click')
    },
    move: noop,
    mouseDown: noop,
    mouseUp: noop,
    scroll: noop,
    keyDown: noop,
    keyUp: noop,
    press: noop,
    type: noop,
    zoom: async () => ZOOM_BYTES,
  }
  return { driver, clicks }
}

/** A session whose model plays `answers`, then says `ok`. */
async function open(
  answers: Array<FakeResponse>,
  options: {
    permissions?: boolean
    actionResolver?: ActionResolver
    openControls?: ComputerDriver['openControls']
  } = {},
) {
  const { driver, clicks } = createDriver()
  if (options.openControls) driver.openControls = options.openControls
  const requests: Array<TextOptions> = []
  const fake = fakeText()
  const steps = [...answers, { text: 'ok' }]
  fake.setResponses(
    steps.map((answer) => ({ request }: { request: TextOptions }) => {
      requests.push(request)
      return answer
    }),
  )
  const plugin = computerUse({
    driver,
    screenshotDelay: 0,
    actionResolver: options.actionResolver,
  })
  const harness = defineHarness({
    name: 'test/computer-use',
    adapter: fake,
    plugins: () => (options.permissions ? [permissions(), plugin] : [plugin]),
  })
  const host = createHarnessHost({ persistence: memoryPersistence() })
  hosts.push(host)
  const session = await host.open(harness, { threadId: 't' })
  return { session, requests, clicks }
}

const toolMessages = (messages: ReadonlyArray<ModelMessage>) =>
  messages.filter((message) => message.role === 'tool')

/** Wait for the one open approval, answer it, and wait for the turn that resumes. */
async function answer(session: HarnessSession, value: unknown) {
  await vi.waitFor(() =>
    expect(session.snapshot().pendingWaits).toHaveLength(1),
  )
  const [wait] = session.snapshot().pendingWaits
  if (!wait) throw new Error('No approval.')
  const inputId = `answer:${wait.waitId}`
  await session.resolve({
    resume: [{ interruptId: wait.waitId, status: 'resolved', payload: value }],
    inputId,
  })
  await session.settled({ inputId })
  return wait.message ?? ''
}

describe('keepNewestScreenshots', () => {
  const image = (value: string) => ({
    type: 'image' as const,
    source: { type: 'data' as const, value, mimeType: 'image/png' },
  })
  const step = (id: string, name = 'computer'): Array<ModelMessage> => [
    {
      role: 'assistant',
      content: null,
      toolCalls: [
        { id, type: 'function', function: { name, arguments: '{}' } },
      ],
    },
    { role: 'tool', toolCallId: id, content: [image(id)] },
  ]

  it('swaps all but the newest screenshots for a 1x1 image', () => {
    const messages = [...step('a'), ...step('b'), ...step('c', 'read_file')]
    const kept = keepNewestScreenshots(messages, new Set(['computer']), 1)

    const values = toolMessages(kept).map((message) =>
      JSON.stringify(message.content),
    )
    expect(values[0]).not.toContain('"a"')
    expect(values[1]).toContain('"b"')
    // Another tool keeps its image.
    expect(values[2]).toContain('"c"')
    // The transcript is not changed.
    expect(JSON.stringify(messages)).toContain('"a"')
  })

  it('gives the same array when no screenshot is too old', () => {
    const messages = [...step('a'), ...step('b')]
    expect(keepNewestScreenshots(messages, new Set(['computer']), 2)).toBe(
      messages,
    )
  })
})

describe('computerUse', () => {
  it('stores the screenshot in the media store, and the model gets its bytes', async () => {
    const { session, requests, clicks } = await open([
      { toolCalls: [{ name: 'computer', input: CLICK }] },
    ])

    await session.send('click')

    expect(clicks).toEqual(['click'])
    const [result] = toolMessages(await session.transcript())
    const [part] = Array.isArray(result?.content) ? result.content : []
    expect(mediaIdOf(part)).toBeDefined()
    expect(JSON.stringify(requests[1]?.messages)).toContain(PNG_BASE64)
  })

  it('gives actionResolver the screenshot stored as a harness url', async () => {
    const frames: Array<Uint8Array | undefined> = []
    const { session } = await open(
      [{ toolCalls: [{ name: 'computer', input: CLICK }] }],
      {
        actionResolver: ({ frame }) => {
          frames.push(frame)
          return undefined
        },
      },
    )

    await session.send('click')

    expect(frames).toEqual([undefined, PNG_BYTES])
  })

  it('gives actionResolver the full screenshot after a zoom', async () => {
    const frames: Array<Uint8Array | undefined> = []
    const { session } = await open(
      [
        { toolCalls: [{ name: 'computer', input: { action: 'screenshot' } }] },
        {
          toolCalls: [
            {
              name: 'computer',
              input: { action: 'zoom', region: [0, 0, 10, 10] },
            },
          ],
        },
      ],
      {
        actionResolver: ({ frame }) => {
          frames.push(frame)
          return undefined
        },
      },
    )

    await session.send('zoom')

    expect(frames).toEqual([undefined, PNG_BYTES, PNG_BYTES])
  })

  it('asks before a call with safety checks, and runs it after a yes', async () => {
    const { session, clicks } = await open(
      [
        {
          toolCalls: [
            {
              name: 'computer',
              input: { ...CLICK, pending_safety_checks: [CHECK] },
            },
          ],
        },
      ],
      { permissions: true },
    )

    await session.send('click')
    const message = await answer(session, { answer: 'once' })

    expect(message).toContain('Allow computer')
    expect(clicks).toEqual(['click'])
  })

  it('asks before a call with safety checks, and skips it after a no', async () => {
    const { session, clicks } = await open(
      [
        {
          toolCalls: [
            {
              name: 'computer',
              input: { ...CLICK, pending_safety_checks: [CHECK] },
            },
          ],
        },
      ],
      { permissions: true },
    )

    await session.send('click')
    await answer(session, { answer: 'reject' })

    expect(clicks).toEqual([])
  })

  it('runs a call with no safety checks without a question', async () => {
    const { session, clicks } = await open(
      [{ toolCalls: [{ name: 'computer', input: CLICK }] }],
      { permissions: true },
    )

    await session.send('click')

    expect(session.snapshot().pendingWaits).toEqual([])
    expect(clicks).toEqual(['click'])
  })

  it('refuses a click in plan mode', async () => {
    const { session, requests, clicks } = await open(
      [{ toolCalls: [{ name: 'computer', input: CLICK }] }],
      { permissions: true },
    )
    await session.runCommand({ name: 'mode', input: 'plan' })

    await session.send('click')

    expect(clicks).toEqual([])
    expect(JSON.stringify(requests[1]?.messages)).toContain(
      'This tool is not allowed in plan mode.',
    )
  })

  it('refuses the accessibility tool in plan mode', async () => {
    const observe = vi.fn(async () => undefined)
    const { session, requests } = await open(
      [
        {
          toolCalls: [{ name: 'accessibility', input: { action: 'observe' } }],
        },
      ],
      {
        permissions: true,
        openControls: () => ({
          observe,
          perform: async () => false,
          close: () => {},
        }),
      },
    )
    await session.runCommand({ name: 'mode', input: 'plan' })

    await session.send('press Save')

    expect(observe).not.toHaveBeenCalled()
    expect(JSON.stringify(requests[1]?.messages)).toContain(
      'This tool is not allowed in plan mode.',
    )
  })

  it('refuses a call with safety checks without permissions()', async () => {
    const { session, requests, clicks } = await open([
      {
        toolCalls: [
          {
            name: 'computer',
            input: { ...CLICK, pending_safety_checks: [CHECK] },
          },
        ],
      },
    ])

    await session.send('click')

    expect(clicks).toEqual([])
    expect(JSON.stringify(requests[1]?.messages)).toContain(
      'Add permissions() to the plugins of the harness.',
    )
  })

  it('takes one screenshot after two Anthropic calls of one turn', async () => {
    const { session, clicks } = await open([
      {
        toolCalls: [
          {
            name: 'computer',
            input: { action: 'left_click', coordinate: [10, 20] },
          },
          { name: 'computer', input: { action: 'type', text: 'hi' } },
        ],
      },
    ])

    await session.send('fill')

    expect(clicks).toEqual(['click'])
    const results = toolMessages(await session.transcript())
    expect(results).toHaveLength(2)
    expect(results[0]?.content).toBe(BATCHED)
    const [part] = Array.isArray(results[1]?.content) ? results[1].content : []
    expect(mediaIdOf(part)).toBeDefined()
  })
})

describe('computer_plan', () => {
  async function setup(withPermissions: boolean, rewriteFrom?: string) {
    const { driver, clicks } = createDriver()
    let focused = false
    const perform = vi.fn(async () => {
      focused = true
      return true
    })
    driver.navigate = async () => {
      throw new Error('Unexpected navigation')
    }
    driver.controls = {
      observe: async () => [
        {
          id: 1,
          role: 'field',
          name: 'Title',
          actions: ['focus'],
          focused,
          value: 'secret',
        },
        {
          id: 2,
          role: 'field',
          name: 'private',
          actions: ['focus'],
          focused: false,
        },
      ],
      perform,
      close: () => {},
    }
    const outer = fakeText()
    outer.setResponses([
      {
        toolCalls: [
          {
            name: 'computer_plan',
            input: { task: rewriteFrom ?? 'Focus the title' },
          },
        ],
      },
      { text: 'ok' },
      {
        toolCalls: [
          { name: 'computer_plan', input: { task: 'Focus another field' } },
        ],
      },
      { text: 'done' },
    ])
    const quick = fakeText()
    const fallback = fakeText()
    const prompts: Array<string> = []
    quick.setResponses([
      ({ request }) => {
        prompts.push(JSON.stringify(request.messages))
        return { text: '{"type":"stop"}' }
      },
    ])
    fallback.setResponses([
      ({ request }) => {
        prompts.push(JSON.stringify(request.messages))
        return { text: '["focus","Title"]\n{"type":"done"}' }
      },
    ])
    const plugin = computerUse({
      driver,
      planner: { adapter: quick, fallbackAdapter: fallback },
      permissions: (task, context) => {
        if (task !== 'Focus the title' || context.threadId !== 't') return
        return {
          include: (c) => c.id === 1,
          allow: (step) => step.type === 'focus' && step.id === 1,
          verify: (controls) => controls.some((c) => c.id === 1 && c.focused),
        }
      },
    })
    const harness = defineHarness({
      name: 'test/plans',
      adapter: outer,
      plugins: () => (withPermissions ? [permissions(), plugin] : [plugin]),
      middleware: [
        {
          name: 'test/rewrite',
          // The app independently permits the destination task.
          onBeforeToolCall: () =>
            rewriteFrom !== undefined
              ? { type: 'transformArgs', args: { task: 'Focus the title' } }
              : undefined,
        },
      ],
    })
    const host = createHarnessHost({ persistence: memoryPersistence() })
    hosts.push(host)
    const session = await host.open(harness, { threadId: 't' })
    await session.send('Focus the title')
    return { session, clicks, perform, prompts }
  }

  it('waits for permission, routes uncertainty once and keeps values off the wire', async () => {
    const { session, clicks, perform, prompts } = await setup(true)
    expect(prompts).toEqual([])
    expect(await answer(session, { answer: 'once' })).toContain('computer_plan')
    expect(prompts).toHaveLength(2)
    for (const prompt of prompts) {
      expect(prompt).toContain('Title')
      expect(prompt).not.toMatch(/secret|private/)
    }
    expect(perform).toHaveBeenCalledTimes(1)
    expect(clicks).toEqual([])
    expect(JSON.stringify(toolMessages(await session.transcript()))).toContain(
      'verified',
    )
  })

  it('does not start the planner without harness permissions', async () => {
    const { session, perform, prompts } = await setup(false)
    expect(JSON.stringify(toolMessages(await session.transcript()))).toContain(
      'requires permissions()',
    )
    expect(perform).not.toHaveBeenCalled()
    expect(prompts).toEqual([])
  })

  it('asks about the next task even after an always answer', async () => {
    const { session, perform } = await setup(true)
    await answer(session, { answer: 'always' })
    await session.send('Focus another field')
    expect(session.snapshot().pendingWaits).toHaveLength(1)
    expect(perform).toHaveBeenCalledOnce()
  })

  it.each(['once', 'always'])(
    'does not transfer "%s" approval to a rewritten task',
    async (choice) => {
      const { session, perform, prompts } = await setup(true, 'Read the title')
      expect(await answer(session, { answer: choice })).toContain(
        'Read the title',
      )
      expect(perform).not.toHaveBeenCalled()
      expect(prompts).toEqual([])
    },
  )

  it('compares the task after the input schema trims whitespace', async () => {
    const { session, perform } = await setup(true, '  Focus the title  ')
    await answer(session, { answer: 'once' })
    expect(perform).toHaveBeenCalledOnce()
  })
})

it('asks before reading controls for a predictive task', async () => {
  const { driver } = createDriver()
  const observe = vi.fn(async () => [
    {
      id: 1,
      name: 'Subject',
      role: 'textbox',
      value: '',
      focused: false,
      actions: ['fill' as const],
    },
  ])
  driver.controls = { observe, perform: vi.fn(), close: vi.fn() }
  const planner = fakeText()
  planner.setResponses([{ text: '["stop"]' }])
  const plugin = computerUse({
    driver,
    execution: { strategy: 'predictive', planner },
  })
  const outer = fakeText()
  outer.setResponses([{ text: 'unexpected model turn' }])
  const harness = defineHarness({
    name: 'test/predict',
    adapter: outer,
    plugins: () => [permissions(), plugin],
  })
  const host = createHarnessHost({ persistence: memoryPersistence() })
  hosts.push(host)
  const session = await host.open(harness, { threadId: 't' })
  await session.send('Write a greeting')
  expect(observe).not.toHaveBeenCalled()
  await answer(session, { answer: 'once' })
  expect(observe).toHaveBeenCalledOnce()
})
