import { chat, toolDefinition } from '@tanstack/ai'
import { fakeText } from '@tanstack/ai/testing'
import { expect, it, vi } from 'vitest'
import { createComputerUse } from '../src/index'
import { executePrediction } from '../src/predictive'
import { createDriver } from './driver'
import type { ComputerControl, ControlSession } from '../src/index'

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
    perform: vi.fn<ControlSession['perform']>(async () => true),
    close: vi.fn(),
  }
  driver.openControls = () => session
  const computer = createComputerUse({ driver, screenshotDelay: 0 })
  return { computer, session, controls, driver }
}

const observe = { name: 'accessibility', input: { action: 'observe' } }
const task = 'Preview the document'

it('starts a desktop task with live controls and strips field values', async () => {
  const { computer, session, controls, driver } = desktop()
  const screenshot = vi.spyOn(driver, 'screenshot')
  const adapter = fakeText()
  adapter.setResponses([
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
  expect(screenshot).not.toHaveBeenCalled()
  expect(session.perform).toHaveBeenCalledExactlyOnceWith(
    { type: 'press', id: 32 },
    expect.any(AbortSignal),
    controls,
  )
  expect(session.observe).toHaveBeenCalledTimes(2)
  expect(session.close).toHaveBeenCalledTimes(1)
})

it('skips automatic observation on request, and keeps a single model turn usable', async () => {
  const { computer, session } = desktop()
  const adapter = fakeText()
  adapter.setResponses([{ text: 'ok' }, { text: 'read' }])
  await computer.run({ task, adapter, initialObservation: false })
  expect(session.observe).not.toHaveBeenCalled()
  expect((await computer.run({ task, adapter, maxIterations: 1 })).text).toBe(
    'read',
  )
  expect(session.observe).toHaveBeenCalledOnce()
  await computer.close()
})

it.each(['added button', 'user edit', 'duplicate', 'unknown'] as const)(
  'checks the whole form during a batch: %s',
  async (scenario) => {
    const { computer, session } = desktop()
    let form: Array<ComputerControl> = ['Title', 'Description'].map(
      (name, i) => ({
        id: i + 1,
        name,
        role: 'AXTextField',
        focused: false,
        actions: ['fill'],
        value: '',
      }),
    )
    session.observe.mockImplementation(async () => form)
    session.perform.mockImplementation(async (step) => {
      if (step.type !== 'fill') return false
      form = form.map((c) =>
        c.id === step.id
          ? { ...c, value: step.text }
          : scenario === 'user edit'
            ? { ...c, value: 'manual edit' }
            : c,
      )
      if (step.id === 1)
        form.push({
          id: 3,
          role: 'Button',
          name: 'Save draft',
          focused: false,
          actions: ['press'],
        })
      return true
    })
    const tool = computer.tools[1]
    if (tool?.name !== 'accessibility' || !tool.execute)
      throw Error('Missing tool')
    const controls = await tool.execute({ action: 'observe' })
    if (!Array.isArray(controls)) throw Error('No controls')
    const id = controls[0]!.id
    const batch = tool.execute({
      action: 'fill_fields',
      fields: [
        { id, text: 'Safari' },
        {
          id:
            scenario === 'duplicate'
              ? id
              : scenario === 'unknown'
                ? id + 2
                : id + 1,
          text: 'Repro',
        },
      ],
    })
    if (scenario === 'added button') {
      expect(JSON.stringify(await batch)).not.toContain('Repro')
      expect(form.map((f) => f.value)).toEqual(['Safari', 'Repro', undefined])
    } else {
      await expect(batch).rejects.toThrow()
      expect(session.perform).toHaveBeenCalledTimes(
        scenario === 'user edit' ? 1 : 0,
      )
    }
    await computer.close()
  },
)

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
  const efforts: Array<string | undefined> = []
  adapter.setResponses([
    ({ request }) => {
      efforts.push(request.reasoning?.level)
      return { error: 'offline' }
    },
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
    ({ request }) => {
      efforts.push(request.reasoning?.level)
      return { text: 'fallback' }
    },
    { text: 'unexpected retry' },
  ])
  expect(
    (
      await computer.run({
        task,
        adapter,
        reasoning: 'off',
        fallbackAdapter,
        fallbackReasoning: 'low',
      })
    ).text,
  ).toBe('fallback')
  expect(efforts).toEqual(['off', 'low'])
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

it('opens predicted controls with the driver as this', async () => {
  const { driver } = createDriver()
  const seen = vi.fn(async () => undefined)
  driver.controls = { observe: seen, perform: async () => true, close() {} }
  driver.openControls = function () {
    return this.controls!
  }
  await executePrediction(driver, 'Look', {
    strategy: 'predictive',
    planner: fakeText(),
  })
  expect(seen).toHaveBeenCalledOnce()
})

it('calls menu approval with the driver as this', async () => {
  const { driver, session } = desktop()
  const selectMenu = vi.fn(async () => true)
  driver.openControls = function () {
    if (this.environment !== 'mac') throw new Error('lost driver')
    return { ...session, selectMenu }
  }
  driver.allowMenu = function (path) {
    return this.environment === 'mac' && path.join('/') === 'File/Export'
  }
  const computer = createComputerUse({ driver, screenshotDelay: 0 })
  const tool = computer.tools.find((t) => t.name === 'select_menu')
  if (tool?.name !== 'select_menu' || !tool.execute)
    throw Error('Missing menu tool')
  await tool.execute({ path: ['File', 'Export'] })
  expect(selectMenu).toHaveBeenCalledOnce()
  await computer.close()
})

it('runs a permitted menu path against the observed window and refuses other paths', async () => {
  const { driver, session, controls } = desktop()
  const selectMenu = vi.fn(async () => true)
  driver.openControls = () => ({ ...session, selectMenu })
  driver.allowMenu = (path) => path.join('/') === 'File/Export/PDF'
  const computer = createComputerUse({ driver, screenshotDelay: 0 })
  const tool = computer.tools.find((t) => t.name === 'select_menu')
  if (tool?.name !== 'select_menu' || !tool.execute)
    throw Error('Missing menu tool')
  const path = ['File', 'Export', 'PDF']
  await tool.execute({ path })
  expect(selectMenu).toHaveBeenCalledExactlyOnceWith(path, undefined, controls)
  expect(session.close).toHaveBeenCalledOnce()
  await expect(tool.execute({ path: ['File', 'Delete'] })).rejects.toThrow(
    'not approved',
  )
  expect(selectMenu).toHaveBeenCalledOnce()
  await computer.close()
})

it('waits for the menu dialog even if the first frame still shows the app', async () => {
  const { driver, session } = desktop()
  driver.openControls = () => ({ ...session, selectMenu: async () => true })
  driver.allowMenu = () => true
  let captures = 0
  driver.screenshot = async () => new Uint8Array([++captures < 3 ? 1 : 2])
  const computer = createComputerUse({
    driver,
    screenshotDelay: { quietMs: 0, pollMs: 1, maxMs: 500 },
  })
  const screen = computer.tools[0]
  const menu = computer.tools.find((t) => t.name === 'select_menu')
  if (screen?.name !== 'computer' || !screen.execute || !menu?.execute)
    throw Error('Missing tools')
  await screen.execute({ action: 'screenshot' })
  expect(await menu.execute({ path: ['File', 'Export'] })).toMatchObject([
    { source: { value: 'Ag==' } },
  ])
  await computer.close()
})

it('discards predicted presses when the next control changes', async () => {
  const { computer, session, controls } = desktop()
  session.observe.mockImplementation(async () => controls.slice())
  controls.push({
    id: 33,
    role: 'Button',
    name: 'Save',
    focused: false,
    actions: ['press'],
  })
  const adapter = fakeText()
  adapter.setResponses([{ text: '["Preview"]\n["Save"]\n{"type":"done"}' }])
  const result = await computer.runPlan({
    planner: { task: 'Preview then Save', adapter },
    steps: [
      { type: 'press', name: 'Preview', verify: () => true },
      { type: 'press', name: 'Save', verify: () => true },
    ],
    onStep: () => {
      controls.splice(1, 1)
    },
  })
  expect(result).toEqual({ status: 'changed', completed: 1 })
  expect(session.perform).toHaveBeenCalledTimes(1)
  await computer.close()
})

function draftDesktop() {
  const { driver, session } = desktop()
  let form: Array<ComputerControl> = [
    {
      id: 1,
      name: 'Subject',
      role: 'AXTextField',
      value: '',
      actions: ['fill'],
      focused: true,
    },
  ]
  session.observe.mockImplementation(async () => form)
  session.perform.mockImplementation(async (step, _, observation) => {
    if (step.type !== 'fill' || observation !== form) return false
    form = form.map((c) => ({ ...c, value: step.text }))
    return true
  })
  const switchTo = vi.fn(async () => true)
  driver.openControls = () => ({ ...session, switchTo })
  const planner = fakeText()
  const fallback = fakeText()
  const computer = createComputerUse({
    driver,
    execution: { strategy: 'predictive', planner, fallback },
  })
  return { session, planner, fallback, computer, driver, switchTo }
}

it('streams a draft from the actual user command with one planning request', async () => {
  const { computer, planner, session, driver, switchTo } = draftDesktop()
  const screenshot = vi.spyOn(driver, 'screenshot')
  const plan = vi.fn(() => ({
    text: '["tab",1]\n["fill","Subject","Hello"]\n["done"]',
  }))
  planner.setResponses([plan])
  const { text } = await chat({
    threadId: 'draft',
    messages: [{ role: 'user', content: 'Draft a greeting on tab 1' }],
    adapter: fakeText(),
    tools: computer.tools,
    middleware: [computer.middleware],
    interrupts: [computer.interrupt],
    stream: false,
  })
  expect(text).toContain('Checked 2 actions')
  expect(plan).toHaveBeenCalledOnce()
  expect(switchTo).toHaveBeenCalledOnce()
  expect(session.perform).toHaveBeenCalledOnce()
  expect(screenshot).not.toHaveBeenCalled()
  await computer.close()
})

it('repairs invalid output without retrying uncertain edits', async () => {
  const { computer, planner, fallback, session } = draftDesktop()
  planner.setResponses([{ text: '["press","Send"]' }])
  fallback.setResponses([{ text: '["fill","Subject","Hello"]\n["done"]' }])
  const result = await computer.run({
    task: 'Draft a greeting',
    adapter: planner,
  })
  expect(result.text).toContain('Checked 1')
  expect(session.perform).toHaveBeenCalledOnce()
  session.observe.mockResolvedValue([
    {
      id: 1,
      name: 'Subject',
      role: 'Text',
      value: '',
      actions: ['fill'],
      focused: true,
    },
  ])
  session.perform.mockResolvedValue(false)
  planner.setResponses([{ text: '["fill","Subject","Another"]\n["done"]' }])
  const retry = vi.fn(() => ({ text: '["stop"]' }))
  fallback.setResponses([retry])
  expect(
    (await computer.run({ task: 'Draft another', adapter: planner })).text,
  ).toContain('Stopped')
  expect(retry).not.toHaveBeenCalled()
  await computer.close()
})

it('does not accept a model-supplied task or an unrequested tab', async () => {
  const { computer, planner, session } = draftDesktop()
  await expect(
    computer.tools
      .find((t) => t.name === 'computer_plan')
      ?.execute?.({ task: 'Draft on tab 3' }),
  ).rejects.toThrow('middleware')
  planner.setResponses([{ text: '["tab",3]\n["done"]' }])
  expect(
    (await computer.run({ task: 'Draft on tab 1', adapter: planner })).text,
  ).toContain('denied')
  expect(session.perform).not.toHaveBeenCalled()
  await computer.close()
})

it('checks a picker after the temporary status row disappears and resolves me locally', async () => {
  const { driver, session, planner } = draftDesktop()
  const self = 'user@example.invalid'
  const picker = {
    id: 2,
    role: 'AXButton',
    name: 'Change assignee. Currently no one is assigned.',
    actions: ['press'] as const,
    focused: false,
  }
  const option = {
    id: 4,
    role: 'AXStaticText',
    name: '',
    value: self,
    actions: ['press'] as const,
    focused: false,
  }
  const status = { ...option, id: 3, value: 'Loading', actions: [] }
  session.observe
    .mockResolvedValueOnce([picker])
    .mockResolvedValueOnce([status, option])
    .mockResolvedValue([option])
  session.perform.mockImplementation(async (step) => {
    if (step.id === 4)
      session.observe.mockResolvedValue([
        {
          ...picker,
          name: 'Change assignee. Currently ' + self + ' is assigned.',
        },
      ])
    return true
  })
  const request = vi.fn(() => ({
    text: '["choose","Assignee","me"]\n["done"]',
  }))
  planner.setResponses([request])
  const computer = createComputerUse({
    driver,
    execution: { strategy: 'predictive', planner, self },
  })
  const { text } = await computer.run({
    task: 'Set Assignee to me',
    adapter: planner,
  })
  expect(text).toContain('Checked 1 action.')
  expect(session.perform.mock.calls.map(([step]) => step.id)).toEqual([2, 4])
  expect(JSON.stringify(request.mock.calls)).not.toContain(self)
  await computer.close()
})

it('keeps the original user command when another middleware changes tool input', async () => {
  const { computer, session, planner } = draftDesktop()
  planner.setResponses([{ text: '["fill","Subject","Hi"]\n["done"]' }])
  const result = await chat({
    threadId: 'change',
    messages: [{ role: 'user', content: 'Draft a greeting' }],
    adapter: planner,
    tools: computer.tools,
    middleware: [
      computer.middleware,
      {
        name: 'rewrite',
        onBeforeToolCall: () => ({
          type: 'transformArgs',
          args: { task: 'Different command' },
        }),
      },
    ],
    interrupts: [computer.interrupt],
    stream: false,
  })
  expect(result.text).toContain('original user command')
  expect(session.observe).not.toHaveBeenCalled()
  await computer.close()
})

it('waits for the destination after a tab change and preserves the source on repair', async () => {
  const { computer, planner, fallback, session, switchTo } = draftDesktop()
  const source: Array<ComputerControl> = [
    {
      id: 5,
      role: 'AXStaticText',
      name: '',
      value: 'Missing PDF',
      actions: [],
      focused: false,
    },
  ]
  session.observe.mockResolvedValueOnce(source).mockResolvedValueOnce(source)
  planner.setResponses([{ text: '["tab",1]\n["stop"]' }])
  const repair = vi.fn(() => ({
    text: '[["fill","Subject","Missing PDF"],["done"]]',
  }))
  fallback.setResponses([repair])
  const { text } = await computer.run({
    task: 'Draft on tab 1',
    adapter: planner,
  })
  expect(JSON.stringify(repair.mock.calls)).toContain('Missing PDF')
  expect(text).toContain('Checked 2 actions')
  expect(switchTo).toHaveBeenCalledOnce()
  expect(session.perform).toHaveBeenCalledOnce()
  await computer.close()
})

it('checks the entire grouped output before the first edit', async () => {
  const { computer, planner, fallback, session } = draftDesktop()
  planner.setResponses([
    { text: '[["fill","Subject","Hello"],["press","Send"]]' },
  ])
  fallback.setResponses([{ text: '["stop"]' }])
  const adapter = Object.assign(fakeText(), { name: 'openai' })
  adapter.setResponses([{ text: 'Screen tools took over.' }])
  const { text } = await computer.run({ task: 'Draft a greeting', adapter })
  expect(text).toBe('Screen tools took over.')
  expect(session.perform).not.toHaveBeenCalled()
  await computer.close()
})

it('reports a window switch when the plan edits nothing', async () => {
  const { computer, planner, fallback, session, switchTo } = draftDesktop()
  planner.setResponses([{ text: '["app","Calculator"]\n["done"]' }])
  const repair = vi.fn(() => ({ text: '["stop"]' }))
  fallback.setResponses([repair])
  const { text } = await computer.run({
    task: 'Open Calculator',
    adapter: planner,
  })
  expect(text).toContain('Switched to another window')
  expect(text).not.toContain('No actions taken')
  expect(repair).toHaveBeenCalledOnce()
  expect(switchTo).toHaveBeenCalledOnce()
  expect(session.perform).not.toHaveBeenCalled()
  await computer.close()
})

it('reports a window switch when the destination does not settle', async () => {
  const { computer, planner, fallback, session, switchTo } = draftDesktop()
  let reads = 0
  session.observe.mockImplementation(async () => {
    reads += 1
    if (reads === 1) {
      return [
        {
          id: 1,
          name: 'Subject',
          role: 'AXTextField',
          value: '',
          actions: ['fill'],
          focused: true,
        },
      ]
    }
    return []
  })
  planner.setResponses([{ text: '["app","Calculator"]\n["done"]' }])
  const repair = vi.fn(() => ({ text: '["fill","Subject","Hi"]\n["done"]' }))
  fallback.setResponses([repair])
  const { text } = await computer.run({
    task: 'Open Calculator',
    adapter: planner,
  })
  expect(text).toContain('Switched to another window')
  expect(text).not.toContain('No actions taken')
  expect(repair).not.toHaveBeenCalled()
  expect(switchTo).toHaveBeenCalledOnce()
  expect(session.perform).not.toHaveBeenCalled()
  await computer.close()
})

it('hands a failed app switch to the screen tools instead of stopping', async () => {
  const { computer, planner, fallback, session, switchTo } = draftDesktop()
  switchTo.mockResolvedValue(false)
  planner.setResponses([{ text: '["app","Calculator"]\n["done"]' }])
  fallback.setResponses([{ text: '["app","Calculator"]\n["done"]' }])
  const adapter = Object.assign(fakeText(), { name: 'openai' })
  adapter.setResponses([{ text: 'Opened Calculator with the screen tools.' }])
  const { text } = await computer.run({
    task: 'Open Calculator and calculate 128 times 37',
    adapter,
  })
  expect(text).toBe('Opened Calculator with the screen tools.')
  expect(session.perform).not.toHaveBeenCalled()
  await computer.close()
})

it('routes one computer to the selected browser session without closing borrowed controls', async () => {
  const { driver, session, planner } = draftDesktop()
  const { driver: web, session: fields } = draftDesktop()
  delete web.openControls
  web.controls = fields
  web.environment = 'browser'
  driver.browser = {
    environment: 'browser',
    display: web.display,
    capabilities: { navigate: false, zoom: false, cursorPosition: false },
    create: async () => web,
  }
  const computer = createComputerUse({
    driver,
    execution: { strategy: 'predictive', planner },
    screenshotDelay: 0,
  })
  planner.setResponses([
    { text: '["fill","Subject","Hello"]\n["done"]' },
    { text: '["fill","Subject","Bye"]\n["done"]' },
  ])
  const adapter = fakeText()
  adapter.setResponses([{ toolCalls: [browser] }])
  const result = await chat({
    threadId: 'pick',
    adapter,
    messages: [{ role: 'user', content: 'Write a greeting in the browser' }],
    tools: computer.tools,
    middleware: [computer.middleware],
    interrupts: [computer.interrupt],
    stream: false,
  })
  expect(result.text).toContain('Checked 1 action')
  expect(fields.perform).toHaveBeenCalledOnce()
  expect(fields.close).not.toHaveBeenCalled()
  expect(session.observe).not.toHaveBeenCalled()
  const desktop = await computer.run({
    task: 'Write a farewell',
    adapter,
    target: 'desktop',
    strategy: 'predictive',
  })
  expect(desktop.text).toContain('Checked 1 action')
  expect(session.perform).toHaveBeenCalledOnce()
  await computer.close()
})

it('allows a standard turn without changing the next task or its tools', async () => {
  const { computer, session, planner } = draftDesktop()
  const adapter = fakeText()
  adapter.setResponses([{ text: 'regular' }])
  planner.setResponses([{ text: '["fill","Subject","Hello"]\n["done"]' }])
  const run = { task: 'Write a greeting', threadId: 't', adapter }
  expect((await computer.run({ ...run, strategy: 'standard' })).text).toBe(
    'regular',
  )
  expect(session.perform).not.toHaveBeenCalled()
  expect((await computer.run(run)).text).toContain('Checked 1 action')
  await computer.close()
})

it.each(['no controls', 'empty controls', 'other tools', 'changed screen'])(
  'uses guarded screen batches for %s',
  async (source) => {
    const { driver, calls } = createDriver()
    const { session, planner } = draftDesktop()
    if (source === 'empty controls') session.observe.mockResolvedValue([])
    if (source === 'other tools' || source === 'empty controls')
      driver.controls = session
    const plan = vi.fn(() => ({ text: '["tools"]' }))
    planner.setResponses([plan])
    const adapter = Object.assign(fakeText(), { name: 'openai' })
    let captures = 0
    driver.screenshot = async () =>
      new Uint8Array([++captures === 1 || source !== 'changed screen' ? 1 : 2])
    adapter.setResponses([
      ({ request }) => {
        expect(request.messages.at(-1)?.content).toEqual([
          expect.objectContaining({ type: 'image' }),
        ])
        return {
          toolCalls: [
            {
              name: 'computer',
              input: {
                actions: [
                  { type: 'click', x: 10, y: 10, button: 'left' },
                  { type: 'type', text: 'Hi' },
                ],
              },
            },
          ],
        }
      },
      { text: 'checked' },
    ])
    const computer = createComputerUse({
      driver,
      screenshotDelay: 0,
      execution: { strategy: 'predictive', planner },
    })
    const result = await computer.run({
      task: 'Click the field and enter Hi',
      adapter,
    })
    expect(result.text).toBe('checked')
    expect(plan).toHaveBeenCalledTimes(source === 'other tools' ? 1 : 0)
    expect(calls.map(([name]) => name)).toEqual(
      source === 'changed screen' ? [] : ['click', 'type'],
    )
    expect(captures).toBe(source === 'changed screen' ? 2 : 3)
    await computer.close()
  },
)

it('never gives a restricted prediction access to screen tools or a standard override', async () => {
  const { driver, planner, session } = draftDesktop()
  const computer = createComputerUse({
    driver,
    execution: { strategy: 'predictive', planner, allow: () => false },
  })
  expect(computer.tools.map((t) => t.name)).toEqual(['computer_plan'])
  const run = { task: 'Enter a greeting', adapter: fakeText() }
  await expect(computer.run({ ...run, strategy: 'standard' })).rejects.toThrow(
    'policy',
  )
  planner.setResponses([
    { text: '["tools"]' },
    { text: '["fill","Subject","Hello"]' },
  ])
  expect((await computer.run(run)).text).toBe(
    'No authorized controls available.',
  )
  expect((await computer.run(run)).text).toContain('denied')
  expect(session.perform).not.toHaveBeenCalled()
  await computer.close()
})

it('skips a "me" pick without a local account label and finishes the plan', async () => {
  const { computer, planner, session } = draftDesktop()
  planner.setResponses([
    {
      text: '["choose","Assignee","me"]\n["fill","Subject","Hello"]\n["done"]',
    },
  ])
  const { text } = await computer.run({
    task: 'Draft a greeting and set Assignee to me',
    adapter: planner,
  })
  expect(text).toBe(
    'Checked 1 action. Nothing submitted. Skipped Assignee: set execution.self to choose "me".',
  )
  expect(session.perform).toHaveBeenCalledOnce()
  await computer.close()
})
