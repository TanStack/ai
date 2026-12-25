import { expect, test } from '@playwright/test'
import { chat } from '@tanstack/ai'
import { createComputerUse, streamControlPlan } from '@tanstack/ai-computer-use'
import { openaiControlPlan } from '@tanstack/ai-computer-use/openai'
import {
  createPlaywrightComputerDriver,
  playwrightComputer,
} from '@tanstack/ai-computer-playwright'
import { createOpenaiChat } from '@tanstack/ai-openai'
import { OPENAI_ANSWER, openaiStream } from '../computer-stream.ts'
import type { Page } from '@playwright/test'

// Exercise the chat stream, plan parser and real control effects without a Mac or a live model.
async function runDraftPlan(page: Page, row: unknown) {
  await page.setContent(
    '<input aria-label="Title"><button onclick="this.remove()">Send</button>',
  )
  const output = JSON.stringify(row) + '\n{"type":"done"}'
  const adapter = createOpenaiChat('gpt-6.1-terra', 'test', {
    fetch: async () =>
      new Response(
        openaiStream('resp_plan', [
          {
            ...OPENAI_ANSWER,
            content: [{ type: 'output_text', text: output, annotations: [] }],
          },
        ])(),
        { headers: { 'content-type': 'text/event-stream' } },
      ),
  })
  const driver = createPlaywrightComputerDriver({
    page,
    controls: { Title: 'textbox', Send: 'button' },
  })
  const computer = createComputerUse({ driver })
  try {
    return await computer.runPlan({
      plan: streamControlPlan('Prepare a draft', (prompt) =>
        chat({
          adapter,
          threadId: 'controls',
          messages: [{ role: 'user', content: prompt }],
        }),
      ),
      allow: (action, control) =>
        action.type === 'fill' && control.name === 'Title',
      verify: () => false,
    })
  } finally {
    driver.controls?.close()
    await computer.close()
  }
}

test('checks each action in a predicted group and stops before a denied press', async ({
  page,
}) => {
  const result = await runDraftPlan(page, [
    ['fill', 'Title', 'Draft'],
    ['press', 'Send'],
  ])
  expect(result).toEqual({ status: 'denied', completed: 1 })
  await expect(page.getByRole('textbox')).toHaveValue('Draft')
  await expect(page.getByRole('button')).toBeVisible()
})

test('a streamed action cannot fill a field by an id omitted from the prompt', async ({
  page,
}) => {
  const result = await runDraftPlan(page, {
    type: 'fill',
    id: 1,
    text: 'Draft',
  })
  expect(result).toEqual({ status: 'unverified', completed: 0 })
  await expect(page.getByRole('textbox')).toHaveValue('')
})

test('Luna fills a field and Terra confirms the checked draft without replaying it', async ({
  page,
}) => {
  await page.setContent(`
    <form onsubmit="event.preventDefault(); document.querySelector('output').textContent=this.elements.title.value">
      <input name="title" aria-label="Title" value="Private value">
    </form><output></output>
  `)
  const field = page.getByRole('textbox')
  const output = page.locator('output')
  const requests: Array<{
    model: string
    store: boolean
    reasoning: { effort: string }
    input: unknown
  }> = []
  const actions: Array<string> = []
  const computer = createComputerUse({
    driver: {
      ...createPlaywrightComputerDriver({ page }),
      controls: {
        observe: async () => [
          {
            id: 3,
            role: 'textbox',
            name: 'Title',
            focused: await field.evaluate((e) => document.activeElement === e),
            actions: ['fill', 'confirm'],
            value: await field.inputValue(),
          },
          {
            id: 4,
            role: 'button',
            name: 'Private label',
            focused: false,
            actions: ['press'],
          },
        ],
        async perform(step) {
          actions.push(step.type)
          if (step.type === 'fill') await field.fill(step.text)
          else if (step.type === 'confirm') await field.press('Enter')
          else return false
          return true
        },
        close() {},
      },
    },
  })
  try {
    const result = await computer.runPlan(
      openaiControlPlan({
        task: 'Set the title to Draft and confirm it.',
        apiKey: 'test',
        fetch: async (_url, init) => {
          requests.push(JSON.parse(String(init?.body)))
          const text =
            requests.length === 1
              ? '{"type":"fill","name":"Title","text":"Draft"}\n{"type":"stop"}'
              : '{"type":"confirm","name":"Title"}\n{"type":"done"}'
          return new Response(
            openaiStream('resp_' + requests.length, [
              {
                ...OPENAI_ANSWER,
                content: [{ type: 'output_text', text, annotations: [] }],
              },
            ])(),
            { headers: { 'content-type': 'text/event-stream' } },
          )
        },
        maxActions: 2,
        include: (c) => c.name === 'Title',
        allow: (step, c) =>
          step.type === 'fill'
            ? step.text === 'Draft' && c.value === 'Private value'
            : step.type === 'confirm' && c.value === 'Draft' && c.focused,
        verifyStep: async (step, _, after) =>
          step.type === 'fill'
            ? after[0]?.value === 'Draft'
            : (await output.textContent()) === 'Draft',
        allowResume: (list, done) =>
          list[0]?.value === 'Draft' &&
          done.length === 1 &&
          done[0]?.type === 'fill',
        verify: async () => (await output.textContent()) === 'Draft',
      }),
    )
    expect(result).toEqual({ status: 'verified', completed: 2 })
    expect(actions).toEqual(['fill', 'confirm'])
    expect(requests.map((r) => [r.model, r.reasoning.effort, r.store])).toEqual(
      [
        ['gpt-6-luna', 'none', false],
        ['gpt-6.1-terra', 'low', false],
      ],
    )
    expect(JSON.stringify(requests)).not.toContain('Private')
    expect(JSON.stringify(requests[1]?.input)).toContain('Already performed')
    await expect(output).toHaveText('Draft')
  } finally {
    await computer.close()
  }
})

test('chat only exposes the task tool and rejects an unapproved task before opening the driver', async ({
  page,
}) => {
  const { fakeText } = await import('@tanstack/ai/testing')
  const agent = fakeText()
  agent.setResponses([
    { toolCalls: [{ name: 'computer_plan', input: { task: 'Send message' } }] },
    { text: 'Stopped' },
  ])
  const requests: Array<string> = []
  const computer = createComputerUse({
    driver: {
      ...createPlaywrightComputerDriver({ page }),
      navigate: async () => {
        throw new Error('unexpected navigation')
      },
    },
    planner: { adapter: fakeText() },
    permissions(task) {
      requests.push(task)
      return undefined
    },
  })
  try {
    expect(computer.tools.map((t) => t.name)).toEqual(['computer_plan'])
    const result = await chat({
      stream: false,
      adapter: agent,
      tools: computer.tools,
      middleware: [computer.middleware],
      interrupts: [computer.interrupt],
      threadId: 'restricted',
      messages: [{ role: 'user', content: 'Prepare a draft' }],
    })
    expect(requests).toEqual(['Send message'])
    expect(result.text).toBe('Stopped')
    expect(result.chunks).toContainEqual(
      expect.objectContaining({
        type: 'TOOL_CALL_RESULT',
        content: JSON.stringify({ status: 'denied', completed: 0 }),
      }),
    )
  } finally {
    await computer.close()
  }
})

test('a fixed plan can use a browser factory without a page, adapter or session', async () => {
  const computer = createComputerUse({
    driver: playwrightComputer({
      startUrl: 'data:text/html,<label>Post<textarea></textarea></label>',
      controls: { Post: 'textbox' },
    }),
  })
  try {
    const result = await computer.runPlan({
      steps: [{ type: 'fill', name: 'Post', text: 'Hello from TanStack AI' }],
    })
    expect(result).toEqual({ status: 'verified', completed: 1 })
  } finally {
    await computer.close()
  }
})

test('a local sequence fills, checks and saves only the named form controls', async ({
  page,
}) => {
  await page.setContent(`
    <label>Title <input></label>
    <label><input type="checkbox"> Reviewed</label>
    <button aria-label="Save draft" onclick="document.querySelector('output').value++"><span role="img">💾</span></button>
    <output>0</output><button>Publish</button>`)
  const driver = createPlaywrightComputerDriver({
    page,
    controls: {
      Title: 'textbox',
      Reviewed: 'checkbox',
      'Save draft': 'button',
    },
  })
  const computer = createComputerUse({ driver })
  try {
    const saves = page.locator('output')
    const result = await computer.runPlan({
      steps: [
        { type: 'fill', name: 'Title', text: 'Draft' },
        { type: 'select', name: 'Reviewed', selected: true },
        {
          type: 'press',
          name: 'Save draft',
          verify: async () => (await saves.textContent()) === '1',
        },
      ],
    })
    expect(result).toEqual({ status: 'verified', completed: 3 })
    await expect(page.getByRole('textbox')).toHaveValue('Draft')
    await expect(page.getByRole('checkbox')).toBeChecked()
    await expect(saves).toHaveText('1')
    expect((await driver.controls?.observe())?.map((c) => c.name)).toEqual([
      'Title',
      'Reviewed',
      'Save draft',
    ])
  } finally {
    await computer.close()
    driver.controls?.close()
  }
})

test('a change during approval never reaches a browser button', async ({
  page,
}) => {
  for (const change of [
    'replace',
    'edit',
    'duplicate',
    'cover',
    'disable',
    'nested role',
    'focusable icon',
    'refresh',
  ]) {
    await page.setContent(
      '<label>Title <input value="Draft"></label><button aria-label="Save" onclick="document.querySelector(\'output\').value++">Save</button><output>0</output>',
    )
    const driver = createPlaywrightComputerDriver({
      page,
      controls: { Title: 'textbox', Save: 'button' },
    })
    const computer = createComputerUse({ driver })
    try {
      const result = await computer.runPlan({
        steps: [{ type: 'press', name: 'Save', verify: () => true }],
        async allow() {
          if (change === 'refresh') await driver.controls?.observe()
          else
            await page.getByRole('button').evaluate((button, kind) => {
              if (kind === 'replace') button.replaceWith(button.cloneNode(true))
              if (kind === 'edit')
                document.querySelector('input')!.value = 'Other'
              if (kind === 'duplicate') button.after(button.cloneNode(true))
              if (kind === 'disable') button.setAttribute('disabled', '')
              if (kind === 'nested role')
                button.innerHTML = '<span role="button">Save</span>'
              if (kind === 'focusable icon')
                button.innerHTML = '<span role="img" tabindex="0">💾</span>'
              if (kind === 'cover') {
                const cover = document.createElement('div')
                cover.style.cssText = 'position:fixed;inset:0'
                document.body.append(cover)
              }
            }, change)
          return true
        },
      })
      expect(result, change).toEqual({ status: 'changed', completed: 0 })
      await expect(page.locator('output')).toHaveText('0')
    } finally {
      await computer.close()
      driver.controls?.close()
    }
  }
})
