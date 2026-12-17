import { expect, test } from '@playwright/test'
import { chat, EventType, maxIterations } from '@tanstack/ai'
import { createPlaywrightComputerDriver } from '@tanstack/ai-computer-playwright'
import { createComputerUse } from '@tanstack/ai-computer-use'
import { createOpenaiChat } from '@tanstack/ai-openai'
import { OPENAI_ANSWER, openaiEvents } from '../computer-stream.ts'
import { fastResolver } from './fast.ts'
import { watchScreen } from './screen.ts'
import { openSharedSocket, responsesSocket } from './socket.ts'
import { loadTask, scriptedTurns, tasks } from './tasks.ts'

test('a task deadline stops a pending handshake', async () => {
  const lifetime = new AbortController()
  const task = new AbortController()
  const pending = openSharedSocket(
    lifetime.signal,
    task.signal,
    (signal) =>
      new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), {
          once: true,
        })
      }),
  )
  task.abort(new Error('Task timed out'))
  await expect(pending).rejects.toThrow('Task timed out')
  expect(lifetime.signal.aborted).toBe(false)
})

for (const end of ['message', 'computer_call']) {
  test(`starts a new task after a ${end} with independent history and timings`, async () => {
    const lifetime = new AbortController()
    const inputs: Array<unknown> = []
    try {
      const task = new AbortController()
      const socket = await openSharedSocket(
        lifetime.signal,
        task.signal,
        (signal) =>
          responsesSocket(signal, async (input) => {
            inputs.push(input.slice())
            return openaiEvents('resp_' + inputs.length, [
              end === 'computer_call' && inputs.length === 1
                ? {
                    type: 'computer_call',
                    call_id: 'pending',
                    id: 'cu_1',
                    status: 'completed',
                    pending_safety_checks: [],
                    actions: [{ type: 'screenshot' }],
                  }
                : OPENAI_ANSWER,
            ])
          }),
      )
      const ask = async (text: string) => {
        const response = await socket.fetch(
          'https://api.openai.com/v1/responses',
          {
            method: 'POST',
            body: JSON.stringify({ input: [{ role: 'user', content: text }] }),
          },
        )
        expect(await response.text()).toContain('response.completed')
      }
      await ask('First task')
      task.abort()
      const first = socket.requests
      expect(socket.nextTask()).toBe(true)
      expect(socket.connectMs).toBe(0)
      expect(socket.requests).toEqual([])
      await ask('Second task')
      expect(inputs).toEqual([
        [{ role: 'user', content: 'First task' }],
        [{ role: 'user', content: 'Second task' }],
      ])
      expect(first).toHaveLength(1)
      expect(socket.requests).toHaveLength(1)
    } finally {
      lifetime.abort()
    }
  })
}

test('a repaint reaches the stream during inference and a fresh check blocks a stale click', async ({
  page,
}) => {
  const controller = new AbortController()
  await page.setContent('<button>Continue</button>')
  const driver = createPlaywrightComputerDriver({ page })
  let captures = 0
  const screen = watchScreen(
    async (options) => {
      captures++
      return driver.screenshot(options)
    },
    controller,
    page,
    'stream',
  )
  try {
    await screen.screenshot()
    await expect.poll(() => screen.stats.streamed).toBeGreaterThan(0)
    const initial = screen.stats.streamed
    await page.locator('button').evaluate((el) => {
      el.textContent = 'Cancel'
    })
    await expect.poll(() => screen.stats.streamed).toBeGreaterThan(initial)
    expect(captures).toBe(1)
    const guard = await screen.guard({
      actions: [{ type: 'click', x: 30, y: 20 }],
    })
    expect(guard?.type).toBe('abort')
    expect(captures).toBe(2)
  } finally {
    controller.abort()
    await screen.done
  }
})

test('a static stream has a bounded wait and can be stopped while observing', async ({
  page,
}) => {
  const controller = new AbortController()
  const driver = createPlaywrightComputerDriver({ page })
  const screen = watchScreen(driver.screenshot, controller, page, 'stream')
  try {
    await screen.screenshot()
    await screen.screenshot()
    expect(screen.stats.timeouts).toBe(1)
    const wait = screen.screenshot()
    controller.abort()
    await expect(wait).rejects.toThrow()
  } finally {
    controller.abort()
    await screen.done
  }
})

for (const resolveStart of [false, true]) {
  test(`Responses socket sends new results after a ${resolveStart ? 'resolver' : 'model'} click`, async ({
    page,
  }) => {
    const task = tasks[1]
    await loadTask(page, task, 1)
    const controller = new AbortController()
    const driver = createPlaywrightComputerDriver({ page })
    const screen = watchScreen(driver.screenshot, controller, page)
    let startPending = resolveStart
    const computer = createComputerUse({
      actionResolver({ frame }) {
        if (!frame || !startPending) return undefined
        startPending = false
        return { type: 'click', x: 120, y: 150 }
      },
      screenshotDelay: 0,
      driver: { ...driver, navigate: undefined, screenshot: screen.screenshot },
    })
    try {
      const socket = await responsesSocket(
        controller.signal,
        scriptedTurns(page, task, 0),
      )
      const stream = chat({
        adapter: createOpenaiChat('gpt-6.3-astra', 'scripted', {
          fetch: socket.fetch,
          maxRetries: 0,
        }),
        messages: [{ role: 'user', content: task.prompt }],
        threadId: 'realtime-test',
        tools: computer.tools,
        interrupts: [computer.interrupt],
        middleware: [
          computer.middleware,
          {
            name: 'guard',
            onGuardToolCall: (_, info) => screen.guard(info.args),
          },
        ],
        agentLoopStrategy: maxIterations(10),
        abortController: controller,
      })
      for await (const event of stream) {
        if (event.type === EventType.RUN_ERROR) throw new Error(event.message)
      }
      await expect(page.locator('main')).toHaveText('Done')
      // The first model screenshot result, plus the local Start click and
      // its screenshot when the resolver answered the next turn.
      expect(socket.requests.length).toBeGreaterThanOrEqual(
        resolveStart ? 3 : 4,
      )
      expect(socket.requests.map((r) => r.items)).toEqual(
        socket.requests.map((_, i) => (resolveStart && i === 1 ? 3 : 1)),
      )
      const last = socket.requests.at(-1)!
      expect(last.bytes).toBeLessThan(last.fullBytes)
      expect(socket.connectMs).toBeGreaterThanOrEqual(0)
      const click = socket.requests.find((r) => r.actions?.includes('click'))
      expect(click?.computerCallMs).toBeGreaterThanOrEqual(click!.firstEventMs!)
      expect(click?.completedMs).toBeGreaterThanOrEqual(click!.computerCallMs!)
      expect(last.computerCallMs).toBeUndefined()
      expect(screen.stats.sent).toBe(
        socket.requests.length - 1 + Number(resolveStart),
      )
    } finally {
      controller.abort()
      await screen.done
      await computer.close()
    }
  })
}

test('a screen change during inference stops input against the old frame', async ({
  page,
}) => {
  const controller = new AbortController()
  const driver = createPlaywrightComputerDriver({ page })
  const screen = watchScreen(driver.screenshot, controller, page)
  try {
    await screen.screenshot()
    await page.setContent('<h1>Different screen</h1>')
    await expect.poll(() => screen.stats.changes).toBeGreaterThan(1)
    expect(await screen.guard({ action: { type: 'wait' } })).toBeUndefined()
    expect((await screen.guard({ actions: [{ type: 'click' }] }))?.type).toBe(
      'abort',
    )
    expect(controller.signal.aborted).toBe(true)
  } finally {
    controller.abort()
    await screen.done
  }
})

test('stop interrupts a pending frame and a model turn', async ({ page }) => {
  const controller = new AbortController()
  const screen = watchScreen(async () => Buffer.from('same'), controller)
  try {
    const socket = await responsesSocket(
      controller.signal,
      scriptedTurns(page, tasks[0], 10000),
    )
    await screen.screenshot()
    const pending = screen.screenshot()
    const response = await socket.fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      body: JSON.stringify({ input: [] }),
      signal: controller.signal,
    })
    expect(() => socket.nextTask()).toThrow('in progress')
    controller.abort()
    await expect(pending).rejects.toThrow()
    await expect(response.text()).rejects.toThrow()
  } finally {
    controller.abort()
    await screen.done
  }
})

test('does not wait for a third repaint when the transition finished during capture', async () => {
  const controller = new AbortController()
  let value = 1
  const screen = watchScreen(
    async () => Buffer.from([value]),
    controller,
    undefined,
    'manual',
  )
  try {
    await screen.screenshot()
    const args = screen.waitForChange({
      actions: [{ type: 'click' }, { type: 'wait' }],
    })?.args
    await screen.guard(args)
    value = 2
    await screen.fresh()
    value = 3
    expect(await screen.screenshot()).toEqual(Buffer.from([3]))
    expect(screen.stats.timeouts).toBe(0)
  } finally {
    controller.abort()
    await screen.done
  }
})

test('a final click and wait returns the frame after the click feedback', async ({
  page,
}) => {
  const controller = new AbortController()
  const driver = createPlaywrightComputerDriver({ page })
  await loadTask(page, tasks[2], 0)
  const screen = watchScreen(driver.screenshot, controller, page)
  try {
    await screen.screenshot()
    const click = { type: 'click', x: 120, y: 150, button: 'left' }
    const wait = { type: 'wait' }
    expect(screen.waitForChange({ actions: [wait] })?.args).toEqual({
      actions: [{ type: 'screenshot' }],
    })
    expect(
      screen.waitForChange({ actions: [click, wait, click] }),
    ).toBeUndefined()
    const args = screen.waitForChange({
      actions: [click, wait],
      pending_safety_checks: [],
    })?.args
    expect(args).toEqual({ actions: [click], pending_safety_checks: [] })
    await screen.guard(args)
    await page.mouse.click(120, 150)
    await screen.screenshot()
    expect(await page.locator('.target').count()).toBe(1)
    expect(screen.stats.timeouts).toBe(0)
  } finally {
    controller.abort()
    await screen.done
  }
})

test('a small unrelated change is safe for one click, a changed target is not', async ({
  page,
}) => {
  const controller = new AbortController()
  const driver = createPlaywrightComputerDriver({ page })
  await page.setContent(
    '<button style="position:absolute;left:20px;top:30px">Go</button><i style="position:absolute;left:400px;width:24px;height:24px;background:red"></i>',
  )
  const screen = watchScreen(driver.screenshot, controller, page)
  const click = { actions: [{ type: 'click', x: 35, y: 40 }] }
  try {
    await screen.screenshot()
    await page.locator('i').evaluate((node) => (node.style.background = 'blue'))
    expect(await screen.guard(click)).toBeUndefined()
    await page.locator('button').evaluate((node) => (node.textContent = 'No'))
    expect((await screen.guard(click))?.type).toBe('abort')
  } finally {
    controller.abort()
    await screen.done
  }
})

test('two verified decisions reach the model in a single review', async ({
  page,
}) => {
  const task = tasks[1]
  await loadTask(page, task, 1)
  const controller = new AbortController()
  const driver = createPlaywrightComputerDriver({ page })
  const screen = watchScreen(driver.screenshot, controller, page)
  let calls = 0
  const resolve = fastResolver({
    page,
    prompt: task.prompt,
    chain: true,
    decisions: [],
    fastMs: 0,
    choose: async () => (++calls === 1 ? 'start' : 'right'),
  })
  const computer = createComputerUse({
    driver: { ...driver, navigate: undefined, screenshot: screen.screenshot },
    screenshotDelay: 0,
    maxResolvedActions: 2,
    maxResolvedTurns: 4,
    actionResolver: (input) => resolve({ ...input, screenshot: screen.fresh }),
  })
  try {
    const socket = await responsesSocket(
      controller.signal,
      scriptedTurns(page, task, 0),
    )
    const stream = chat({
      adapter: createOpenaiChat('gpt-6.3-astra', 'scripted', {
        fetch: socket.fetch,
        maxRetries: 0,
      }),
      messages: [{ role: 'user', content: task.prompt }],
      tools: computer.tools,
      interrupts: [computer.interrupt],
      middleware: [
        computer.middleware,
        {
          name: 'guard',
          onGuardToolCall: (_, info) => screen.guard(info.args),
        },
      ],
      threadId: 'chained',
      agentLoopStrategy: maxIterations(8),
      abortController: controller,
    })
    for await (const event of stream) {
      if (event.type === EventType.RUN_ERROR) throw new Error(event.message)
    }
    await expect(page.locator('main')).toHaveText('Done')
    expect(calls).toBe(2)
    expect(socket.requests).toHaveLength(1)
    expect(socket.requests[0].actions).toBeUndefined()
  } finally {
    controller.abort()
    await screen.done
    await computer.close()
  }
})

test('an uncertain or incorrect decision gives the turn back', async ({
  page,
}) => {
  const task = tasks[1]
  await loadTask(page, task, 1)
  await page.getByText('Start', { exact: true }).click()
  await page.locator('.target').waitFor()
  const frame = await page.screenshot()
  for (const answer of ['unsure', 'left', 'timeout'] as const) {
    const resolve = fastResolver({
      page,
      prompt: task.prompt,
      fastMs: 0,
      decisions: [],
      choose: async () => {
        if (answer === 'timeout') throw new Error('timed out')
        return answer
      },
    })
    expect(
      await resolve({
        frame,
        screenshot: async () => frame,
        signal: new AbortController().signal,
        messages: [],
        threadId: 'uncertain',
      }),
    ).toBeUndefined()
  }
})

test('the transport refuses other endpoints, overlapping tasks and foreign history', async () => {
  const controller = new AbortController()
  try {
    const socket = await responsesSocket(controller.signal, async () =>
      openaiEvents('resp_test', [OPENAI_ANSWER]),
    )
    const url = 'https://api.openai.com/v1/responses'
    const post = (body: unknown) => ({
      method: 'POST',
      body: JSON.stringify(body),
    })
    await expect(
      socket.fetch('https://example.com/v1/responses', post({ input: [] })),
    ).rejects.toThrow('only supports')
    await expect(
      socket.fetch(url, post({ input: [], previous_response_id: 'other' })),
    ).rejects.toThrow('external history')
    const first = await socket.fetch(url, post({ input: [] }))
    await expect(socket.fetch(url, post({ input: [] }))).rejects.toThrow(
      'Overlapping',
    )
    await first.text()
    await expect(socket.fetch(url, post({ input: [] }))).rejects.toThrow(
      'Missing or duplicate',
    )
    expect(socket.requests).toHaveLength(1)
    socket.close()
    expect(socket.nextTask()).toBe(false)
  } finally {
    controller.abort()
  }
})

test('the public screenshot guard stops input and shows the page when it changed', async ({
  page,
}) => {
  await page.setContent('<button>First</button>')
  const computer = createComputerUse({
    driver: createPlaywrightComputerDriver({ page }),
    screenshotDelay: { quietMs: 10, pollMs: 5, maxMs: 150 },
    guardScreenshots: true,
  })
  try {
    const [tool] = computer.tools
    if (!tool.execute) throw new Error('Missing computer tool')
    await tool.execute({ action: 'screenshot' })
    await page.setContent('<button onclick="this.remove()">Second</button>')
    const result = await tool.execute({
      action: 'left_click',
      coordinate: [20, 15],
    })
    expect(result).toContainEqual({
      type: 'text',
      content: expect.stringContaining('did not run'),
    })
    expect(result).toContainEqual(expect.objectContaining({ type: 'image' }))
    await expect(page.getByRole('button')).toHaveText('Second')
  } finally {
    await computer.close()
  }
})
