import { chat, toolDefinition } from '@tanstack/ai'
import { fakeText } from '@tanstack/ai/testing'
import { expect, it, vi } from 'vitest'
import { createComputerUse } from '../src/index'
import { createDriver } from './driver'
import type { ComputerControl } from '../src/index'

function desktop() {
  const { driver } = createDriver()
  driver.environment = 'mac'
  const controls: Array<ComputerControl> = [
    {
      id: 32,
      role: 'Button',
      name: 'Preview',
      focused: false,
      actions: ['press'],
      value: 'private',
    },
  ]
  const session = {
    observe: vi.fn(async () => controls),
    perform: vi.fn(async () => true),
    close: vi.fn(),
  }
  driver.openControls = () => session
  const computer = createComputerUse({ driver, screenshotDelay: 0 })
  return { computer, session, controls, driver }
}

const observe = { name: 'accessibility', input: { action: 'observe' } }
const task = 'Preview the document'

it('uses live controls through chat and strips field values', async () => {
  const { computer, session, controls } = desktop()
  const adapter = fakeText()
  adapter.setResponses([
    { toolCalls: [observe] },
    ({ request }) => {
      const content = request.messages.at(-1)?.content
      if (typeof content !== 'string') throw new Error('Missing controls')
      expect(content).toContain('Preview')
      expect(content).not.toContain('private')
      return {
        toolCalls: [
          {
            name: 'accessibility',
            input: { action: 'press', id: JSON.parse(content)[0].id },
          },
        ],
      }
    },
    { text: 'Preview opened' },
  ])
  expect((await computer.run({ task, adapter })).text).toBe('Preview opened')
  expect(session.perform).toHaveBeenCalledExactlyOnceWith(
    { type: 'press', id: 32 },
    expect.any(AbortSignal),
    controls,
  )
  expect(session.observe).toHaveBeenCalledTimes(2)
  expect(session.close).toHaveBeenCalledTimes(1)
})

it('refuses a stale id and closes the session even on failure', async () => {
  const { computer, session } = desktop()
  const tool = computer.tools[1]
  if (tool?.name !== 'accessibility' || !tool.execute)
    throw new Error('Missing tool')
  const controls = await tool.execute({ action: 'observe' })
  if (!Array.isArray(controls)) throw new Error('Missing controls')
  await tool.execute({ action: 'observe' })
  await expect(
    tool.execute({ action: 'press', id: controls[0]!.id }),
  ).rejects.toThrow('Unknown control')
  expect(session.perform).not.toHaveBeenCalled()
  expect(session.close).toHaveBeenCalledTimes(2)
  await computer.close()
})

it('releases a fresh session per approved plan and keeps restricted tools separate', async () => {
  const { driver, session } = desktop()
  const computer = createComputerUse({
    driver,
    planner: { adapter: fakeText() },
    permissions: () => undefined,
  })
  expect(computer.tools.map((t) => t.name)).toEqual(['computer_plan'])
  const result = await computer.runPlan({
    steps: [{ type: 'press', name: 'Preview', verify: () => true }],
  })
  expect(result.status).toBe('verified')
  expect(session.close).toHaveBeenCalledTimes(1)
  await computer.close()
})

it('falls back before tools and never replays a tool after a model failure', async () => {
  const { computer, session, driver } = desktop()
  const click = vi.spyOn(driver, 'click')
  const adapter = fakeText()
  const fallbackAdapter = fakeText()
  adapter.setResponses([
    { error: 'offline' },
    {
      toolCalls: [
        {
          name: 'computer',
          input: { action: { type: 'click', button: 'left', x: 10, y: 16 } },
        },
      ],
    },
    { error: 'lost connection' },
  ])
  fallbackAdapter.setResponses([
    { text: 'fallback' },
    { text: 'unexpected retry' },
  ])
  expect((await computer.run({ task, adapter, fallbackAdapter })).text).toBe(
    'fallback',
  )
  await expect(
    computer.run({ task, adapter, fallbackAdapter }),
  ).rejects.toThrow('lost connection')
  expect(click).toHaveBeenCalledTimes(1)
  expect(session.perform).not.toHaveBeenCalled()
  await expect(
    computer.run({ target: 'browser', task, adapter }),
  ).rejects.toThrow('browser adapter')
  await computer.close()
})

const browser = { name: 'switch_computer', input: { target: 'browser' } }
const selectDesktop = { name: 'switch_computer', input: { target: 'desktop' } }

function bothTargets() {
  const { driver, session } = desktop()
  const web = createDriver().driver
  const create = vi.fn(async () => web)
  driver.browser = {
    display: web.display,
    environment: 'browser',
    capabilities: { zoom: false, cursorPosition: false, navigate: false },
    create,
  }
  const computerUse = createComputerUse({ driver, screenshotDelay: 0 })
  const adapter = fakeText()
  const request = {
    adapter,
    tools: computerUse.tools,
    middleware: [computerUse.middleware],
    interrupts: [computerUse.interrupt],
    stream: false as const,
    threadId: 'chat',
    messages: [{ role: 'user' as const, content: task }],
  }
  return { adapter, create, session, request, driver, computerUse }
}

it('combines chat tools and middleware, isolates targets by thread and drops them on close', async () => {
  const { adapter, session, request, computerUse } = bothTargets()
  const onBeforeToolCall = vi.fn()
  const other = toolDefinition({
    name: 'extra',
    description: 'An app tool',
  }).server(() => 'ok')
  const tools = Object.freeze([other, ...computerUse.tools])
  const names = ({
    request: model,
  }: {
    request: { tools?: ReadonlyArray<{ name: string }> }
  }) => ({
    text: model.tools?.map((t) => t.name).join(',') ?? '',
  })
  adapter.setResponses([
    { toolCalls: [selectDesktop] },
    { toolCalls: [observe] },
    names,
    names,
    names,
    names,
  ])
  const result = await chat({
    ...request,
    tools,
    middleware: [computerUse.middleware, { name: 'app', onBeforeToolCall }],
    interrupts: [computerUse.interrupt],
  })
  expect(result.text).toBe('extra,switch_computer,computer,accessibility')
  expect(onBeforeToolCall).toHaveBeenCalledTimes(2)
  expect(session.observe).toHaveBeenCalledOnce()
  expect((await chat({ ...request, threadId: 'other' })).text).toBe(
    'switch_computer',
  )
  expect((await chat(request)).text).toContain('accessibility')
  await computerUse.close('chat')
  expect(session.close).toHaveBeenCalledOnce()
  expect((await chat(request)).text).toBe('switch_computer')
  await computerUse.close()
})

it('blocks mixed turns and removes desktop access if the requested browser fails', async () => {
  const { adapter, session, request, computerUse, create } = bothTargets()
  create.mockRejectedValueOnce(new Error('browser failed'))
  adapter.setResponses([
    { toolCalls: [selectDesktop] },
    { toolCalls: [browser, observe] },
    { toolCalls: [browser] },
    ({ request: model }) => {
      expect(model.tools?.map((tool) => tool.name)).toEqual(['switch_computer'])
      return { toolCalls: [browser] }
    },
    { text: 'ready' },
  ])
  expect((await chat(request)).text).toBe('ready')
  expect(session.observe).not.toHaveBeenCalled()
  expect(create).toHaveBeenCalledTimes(2)
  await computerUse.close()
})

it('keeps the planner permission boundary when the local driver also has a browser', async () => {
  const { adapter, driver, request, create } = bothTargets()
  const permissions = vi.fn(() => undefined)
  const computerUse = createComputerUse({
    driver,
    planner: { adapter },
    permissions,
  })
  adapter.setResponses([
    ({ request: model }) => {
      expect(model.tools?.map((tool) => tool.name)).toEqual(['computer_plan'])
      return { toolCalls: [{ name: 'computer_plan', input: { task } }] }
    },
    { text: 'denied' },
  ])
  expect(
    (
      await chat({
        ...request,
        tools: computerUse.tools,
        middleware: [computerUse.middleware],
      })
    ).text,
  ).toBe('denied')
  expect(permissions).toHaveBeenCalledOnce()
  expect(create).not.toHaveBeenCalled()
  await computerUse.close()
})
