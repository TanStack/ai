import { test, expect } from '@playwright/test'
import {
  EventType,
  INTERRUPT_PAYLOAD_METADATA_KEY,
  chat,
  genericInterruptContinuationFromDescriptor,
  maxIterations,
  wrapGenericInterruptContinuation,
} from '@tanstack/ai'
import { createGeminiChat } from '@tanstack/ai-gemini'
import { createAnthropicChat } from '@tanstack/ai-anthropic'
import { createComputerUse } from '@tanstack/ai-computer-use'
import { computerUse } from '@tanstack/ai-computer-use/harness'
import { createHarnessHost, defineHarness } from '@tanstack/ai-harness'
import { permissions } from '@tanstack/ai-harness/plugins'
import { memoryPersistence } from '@tanstack/ai-persistence'
import {
  createPlaywrightComputerDriver,
  playwrightComputer,
  playwrightAdapter,
} from '@tanstack/ai-computer-playwright'
import { localComputer } from '@tanstack/ai-computer-local'
import { createOpenaiChat } from '@tanstack/ai-openai'
import {
  ANTHROPIC_START,
  OPENAI_ANSWER,
  anthropicEnd,
  anthropicStream,
  openaiStream,
  sse,
  toolsetCall,
} from './computer-stream'
import type { Browser, BrowserContext, Locator, Page } from '@playwright/test'
import type { ModelMessage, StreamChunk } from '@tanstack/ai'
import type { RobotLike } from '@tanstack/ai-computer-local'
import type { ActionResolver } from '@tanstack/ai-computer-use'

/**
 * Computer use from end to end. A real Playwright page is the computer.
 * `createComputerUse` with the Playwright driver runs the actions on it.
 * `playwrightComputer` makes one page for each thread from the `browser`
 * fixture. `localComputer` runs on a fake robot, because CI has no desktop.
 *
 * `chat()` runs in the spec process. A mock `fetch` sends the model streams
 * and keeps each request body. No app server and no API key are used.
 */

const PAGE_HTML = `
  <button id="go" onclick="document.getElementById('status').textContent = 'clicked'">Go</button>
  <p id="status">idle</p>
  <input id="name" />
`

const START_URL = 'https://computer.test/start'
const FORM_URL = 'https://computer.test/form'

const USER_MESSAGE: ModelMessage = { role: 'user', content: 'Fill the form.' }

const SAFETY_CHECK = {
  id: 'sc_e2e',
  code: 'malicious_instructions',
  message: 'The page asks the model to do something else.',
}

/** The `navigate` function tool in an OpenAI request body. */
const OPENAI_NAVIGATE_TOOL = { type: 'function', name: 'navigate' }

type MockModel = ReturnType<typeof mockModel>
type ComputerUse = ReturnType<typeof createComputerUse>

/** A mock `fetch` that sends one stream per request, in order. */
function mockModel(streams: Array<() => ReadableStream<Uint8Array>>) {
  const bodies: Array<unknown> = []
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init)
    bodies.push(JSON.parse(await request.text()))
    const stream = streams[bodies.length - 1]
    if (!stream)
      throw new Error(`No model response for request ${bodies.length}`)
    return new Response(stream(), {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    })
  }
  return { fetch, bodies }
}

/** An OpenAI `computer_call` item with one action and no safety checks. */
function computerCall(
  name: string,
  action: { type: string; [field: string]: unknown },
) {
  return {
    type: 'computer_call',
    id: `cu_${name}`,
    call_id: `call_cu_${name}`,
    status: 'completed',
    action,
    pending_safety_checks: [],
  }
}

async function openForm(page: Page) {
  await page.setContent(PAGE_HTML)
  return {
    button: await centerOf(page.locator('#go')),
    input: await centerOf(page.locator('#name')),
  }
}

async function centerOf(locator: Locator) {
  const box = await locator.boundingBox()
  if (!box) throw new Error('The element has no bounding box.')
  return {
    x: Math.round(box.x + box.width / 2),
    y: Math.round(box.y + box.height / 2),
  }
}

function computerUseFor(
  page: Page,
  options: { batchScreenshots?: boolean; actionResolver?: ActionResolver } = {},
) {
  return createComputerUse({
    driver: createPlaywrightComputerDriver({ page }),
    screenshotDelay: 0,
    ...options,
  })
}

/**
 * One Anthropic turn with three computer toolset calls: click the button,
 * click the input, type `hello`. Returns the request bodies.
 */
async function runToolsetTurn(
  page: Page,
  options: { batchScreenshots?: boolean } = {},
) {
  const { button, input } = await openForm(page)
  const computer = computerUseFor(page, options)
  const model = mockModel([
    anthropicStream([
      ANTHROPIC_START,
      ...toolsetCall(0, 'toolu_button', 'left_click', {
        coordinate: [button.x, button.y],
      }),
      ...toolsetCall(1, 'toolu_input', 'left_click', {
        coordinate: [input.x, input.y],
      }),
      ...toolsetCall(2, 'toolu_type', 'type', { text: 'hello' }),
      ...anthropicEnd('tool_use'),
    ]),
    anthropicStream([ANTHROPIC_START, ...anthropicEnd('end_turn')]),
  ])
  await drain(
    chat({
      adapter: createAnthropicChat('claude-opus-5-5', 'sk-ant-e2e-dummy', {
        fetch: model.fetch,
      }),
      messages: [USER_MESSAGE],
      threadId: 'thread-cu-toolset',
      tools: computer.tools,
      middleware: [computer.middleware],
      interrupts: [computer.interrupt],
    }),
  )
  await expect(page.locator('#status')).toHaveText('clicked')
  await expect(page.locator('#name')).toHaveValue('hello')
  expect(model.bodies).toHaveLength(2)
  return model.bodies
}

/** An Anthropic tool result with a screenshot. */
function screenshotResult(toolUseId: string) {
  return expect.objectContaining({
    type: 'tool_result',
    tool_use_id: toolUseId,
    content: expect.arrayContaining([
      expect.objectContaining({
        type: 'image',
        source: expect.objectContaining({
          type: 'base64',
          data: expect.stringMatching(/^./),
        }),
      }),
    ]),
  })
}

/** An Anthropic tool result that waits for the screenshot of a later call. */
function batchedResult(toolUseId: string) {
  return expect.objectContaining({
    type: 'tool_result',
    tool_use_id: toolUseId,
    content:
      'Done. A later action of this turn returns the screenshot. If that action fails, take a screenshot.',
  })
}

/** The tool results in the second request. */
function expectResults(body: unknown, results: Array<unknown>) {
  expect(body).toMatchObject({
    messages: expect.arrayContaining([
      expect.objectContaining({
        role: 'user',
        content: expect.arrayContaining(results),
      }),
    ]),
  })
}

/**
 * The run has no error, and the model answered a turn of its own: a
 * `RUN_FINISHED` that no middleware answered.
 */
function expectModelReview(chunks: Array<StreamChunk>) {
  expect(chunks.some((chunk) => chunk.type === EventType.RUN_ERROR)).toBe(false)
  const finished = chunks.filter(
    (chunk) => chunk.type === EventType.RUN_FINISHED,
  )
  const fromModel = finished.filter(
    (chunk) => !JSON.stringify(chunk.metadata ?? {}).includes('answeredBy'),
  )
  expect(fromModel.length).toBeGreaterThan(0)
}
/**
 * A resolver that takes the first screenshot, then clicks `target` once, then
 * gives every turn to the model.
 */
function clickOnce(target: { x: number; y: number }): ActionResolver {
  let clicked = false
  return ({ frame }) => {
    if (!frame) return { type: 'screenshot' }
    if (clicked) return undefined
    clicked = true
    return { type: 'click', ...target }
  }
}

/**
 * Computer use with `playwrightComputer` on the `browser` fixture. Each new
 * context serves `PAGE_HTML` for every `https://computer.test` URL. The
 * contexts stay in `contexts` in the order the threads open them.
 */
function routedComputerUse(browser: Browser) {
  const contexts: Array<BrowserContext> = []
  const computerUse = createComputerUse({
    driver: playwrightComputer({
      startUrl: START_URL,
      browser: {
        async newContext(options) {
          const context = await browser.newContext(options)
          await context.route('https://computer.test/**', (route) =>
            route.fulfill({ contentType: 'text/html', body: PAGE_HTML }),
          )
          contexts.push(context)
          return context
        },
        close: () => browser.close(),
      },
    }),
    screenshotDelay: 0,
  })
  return { computerUse, contexts }
}

/** The one page that the factory opens in a context. */
function pageOf(context: BrowserContext) {
  const [page] = context.pages()
  if (!page) throw new Error('The context has no page.')
  return page
}

function openaiAdapter(model: MockModel) {
  return createOpenaiChat('gpt-6.1-sol', 'sk-e2e-dummy', {
    fetch: model.fetch,
  })
}

/** Run one OpenAI chat with computer use in a thread, to the end. */
function runOpenai(
  computerUse: ComputerUse,
  model: MockModel,
  threadId: string,
) {
  return drain(
    chat({
      adapter: openaiAdapter(model),
      messages: [USER_MESSAGE],
      threadId,
      tools: computerUse.tools,
      middleware: [computerUse.middleware],
      interrupts: [computerUse.interrupt],
    }),
  )
}

async function drain(stream: AsyncIterable<StreamChunk>) {
  const chunks: Array<StreamChunk> = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

/** The assistant message with the tool calls of a paused run. */
function assistantFromChunks(chunks: Array<StreamChunk>): ModelMessage {
  const toolCalls = chunks.flatMap((chunk) => {
    if (chunk.type !== EventType.TOOL_CALL_START) return []
    const end = chunks.find(
      (item) =>
        item.type === EventType.TOOL_CALL_END &&
        item.toolCallId === chunk.toolCallId,
    )
    const input = end?.type === EventType.TOOL_CALL_END ? end.input : {}
    return [
      {
        id: chunk.toolCallId,
        type: 'function' as const,
        function: {
          name: chunk.toolCallName,
          arguments: JSON.stringify(input),
        },
        metadata: chunk.metadata,
      },
    ]
  })
  return { role: 'assistant', content: null, toolCalls }
}

function interruptOutcome(chunks: Array<StreamChunk>) {
  const finished = chunks.find((chunk) => chunk.type === EventType.RUN_FINISHED)
  const outcome =
    finished?.type === EventType.RUN_FINISHED ? finished.outcome : undefined
  if (outcome?.type !== 'interrupt') {
    throw new Error('The run did not end with an interrupt.')
  }
  return outcome.interrupts
}

function geminiModel(calls: Array<{ name: string; args: object }>) {
  const parts = calls.map((call, index) => ({
    functionCall: { id: 'g' + index, ...call },
    thoughtSignature: 'signature-' + index,
  }))
  const model = mockModel(
    [...parts, { text: 'Done' }].map(
      (part) => () =>
        sse([
          'data: ' +
            JSON.stringify({
              candidates: [
                {
                  content: { role: 'model', parts: [part] },
                  finishReason: 'STOP',
                  index: 0,
                },
              ],
            }) +
            '\n\n',
        ]),
    ),
  )
  const httpOptions = { baseUrl: 'https://gemini.invalid', fetch: model.fetch }
  return {
    adapter: createGeminiChat('gemini-4-hydrogen', 'dummy', { httpOptions }),
    bodies: model.bodies,
  }
}

test.describe('Gemini computer use', () => {
  test('switches targets, navigates in Chromium and maps desktop coordinates', async ({
    browser,
  }) => {
    const { robot, calls } = fakeRobot()
    const computer = createComputerUse({
      driver: localComputer({
        robot,
        // The same tools on every OS. macOS and Windows add accessibility.
        accessibility: false,
        browser: playwrightAdapter({
          browser: {
            async newContext(options) {
              const context = await browser.newContext(options)
              await context.route(FORM_URL, (route) =>
                route.fulfill({ contentType: 'text/html', body: PAGE_HTML }),
              )
              return context
            },
            close: () => browser.close(),
          },
        }),
      }),
      screenshotDelay: 0,
    })
    const { adapter, bodies } = geminiModel([
      { name: 'switch_computer', args: { target: 'browser' } },
      { name: 'navigate', args: { url: FORM_URL } },
      { name: 'switch_computer', args: { target: 'desktop' } },
      { name: 'click', args: { x: 500, y: 250, intent: 'Click the desktop' } },
    ])
    try {
      const result = await chat({
        adapter,
        threadId: 'gemini-switch',
        messages: [USER_MESSAGE],
        tools: computer.tools,
        middleware: [computer.middleware],
        interrupts: [computer.interrupt],
        agentLoopStrategy: maxIterations(8),
        stream: false,
      })
      expect(result.text).toBe('Done')
      expect(bodies[1]).toMatchObject({
        tools: [
          { computerUse: { environment: 'ENVIRONMENT_BROWSER' } },
          { functionDeclarations: [{ name: 'switch_computer' }] },
        ],
      })
      expect(bodies[2]).toMatchObject({
        contents: [
          { role: 'user' },
          { role: 'model' },
          { role: 'user' },
          { role: 'model' },
          {
            parts: [
              {
                functionResponse: {
                  name: 'navigate',
                  parts: [{ inlineData: { mimeType: 'image/png' } }],
                },
              },
            ],
          },
        ],
      })
      expect(bodies[3]).toMatchObject({
        tools: [
          { computerUse: { environment: 'ENVIRONMENT_DESKTOP' } },
          { functionDeclarations: [{ name: 'switch_computer' }] },
        ],
      })
      expect(calls).toEqual(['moveMouse 1280 400', 'mouseClick left'])
    } finally {
      await computer.close()
    }
  })

  test('opens the browser and focuses the field specified by a type call', async ({
    page,
  }) => {
    const { input } = await openForm(page)
    const size = page.viewportSize()!
    const computer = computerUseFor(page)
    const { adapter } = geminiModel([
      { name: 'open_web_browser', args: {} },
      {
        name: 'type',
        args: {
          x: Math.ceil((1000 * input.x) / size.width),
          y: Math.ceil((1000 * input.y) / size.height),
          text: 'TanDive',
        },
      },
    ])
    try {
      await computer.run({ adapter, task: 'Enter TanDive in the name field' })
      await expect(page.locator('#name')).toHaveValue('TanDive')
    } finally {
      await computer.close()
    }
  })

  for (const approved of [true, false]) {
    test(
      approved
        ? 'preserves the signed function call and returns a screenshot after approval'
        : 'leaves the page untouched and sends no acknowledgement after a refusal',
      async ({ page }) => {
        const { button } = await openForm(page)
        const computer = computerUseFor(page)
        const size = page.viewportSize()!
        const args = {
          x: Math.ceil((1000 * button.x) / size.width),
          y: Math.ceil((1000 * button.y) / size.height),
          safety_decision: {
            decision: 'require_confirmation',
            explanation: 'Confirm this click.',
          },
        }
        const { adapter, bodies } = geminiModel([{ name: 'click', args }])
        const options = {
          adapter,
          threadId: 'gemini-approve',
          tools: computer.tools,
          middleware: [computer.middleware],
          interrupts: [computer.interrupt],
        }
        try {
          const waiting = await drain(
            chat({ ...options, runId: 'pending', messages: [USER_MESSAGE] }),
          )
          const [paused] = interruptOutcome(waiting)
          if (!paused) throw new Error('No approval requested.')
          expect(paused.message).toBe('Confirm this click.')
          await expect(page.locator('#status')).toHaveText('idle')
          const continuation =
            genericInterruptContinuationFromDescriptor(paused)
          if (!continuation) throw new Error('Missing continuation.')
          await drain(
            chat({
              ...options,
              parentRunId: 'pending',
              messages: [USER_MESSAGE, assistantFromChunks(waiting)],
              resume: [
                {
                  interruptId: paused.id,
                  status: 'resolved',
                  payload: { approved },
                  metadata: wrapGenericInterruptContinuation(continuation),
                },
              ],
            }),
          )
          if (!approved) {
            await expect(page.locator('#status')).toHaveText('idle')
            expect(JSON.stringify(bodies)).not.toContain(
              'safety_acknowledgement',
            )
            return
          }
          await expect(page.locator('#status')).toHaveText('clicked')
          expect(bodies[1]).toMatchObject({
            contents: [
              { role: 'user' },
              {
                role: 'model',
                parts: [
                  {
                    functionCall: { name: 'click', id: 'g0', args },
                    thoughtSignature: 'signature-0',
                  },
                ],
              },
              {
                role: 'user',
                parts: [
                  {
                    functionResponse: {
                      name: 'click',
                      id: 'g0',
                      response: { safety_acknowledgement: true },
                      parts: [{ inlineData: { mimeType: 'image/png' } }],
                    },
                  },
                ],
              },
            ],
          })
        } finally {
          await computer.close()
        }
      },
    )
  }

  test('keeps exact resolver pixels and replays native calls for model review', async ({
    page,
  }) => {
    const { button } = await openForm(page)
    const computer = computerUseFor(page, { actionResolver: clickOnce(button) })
    const { adapter, bodies } = geminiModel([])
    try {
      await computer.run({ adapter, task: 'Click Go' })
      await expect(page.locator('#status')).toHaveText('clicked')
      expect(bodies).toHaveLength(1)
      expect(bodies[0]).toMatchObject({
        contents: [
          { role: 'user' },
          { parts: [{ functionCall: { name: 'take_screenshot' } }] },
          { role: 'user' },
          {
            parts: [
              {
                functionCall: {
                  name: 'click',
                  args: { x: expect.any(Number), y: expect.any(Number) },
                },
              },
            ],
          },
          { role: 'user' },
        ],
      })
    } finally {
      await computer.close()
    }
  })
})

test.describe('computer use with a Playwright page', () => {
  test('openai computer tool runs a batch of actions on the page', async ({
    page,
  }) => {
    const { button, input } = await openForm(page)
    const computerUse = computerUseFor(page)
    const model = mockModel([
      openaiStream('resp_cu_1', [
        {
          type: 'computer_call',
          id: 'cu_batch',
          call_id: 'call_cu_batch',
          status: 'completed',
          actions: [
            { type: 'click', button: 'left', ...button },
            { type: 'click', button: 'left', ...input },
            { type: 'type', text: 'hello' },
          ],
          pending_safety_checks: [],
        },
      ]),
      openaiStream('resp_cu_2', [OPENAI_ANSWER]),
    ])

    await runOpenai(computerUse, model, 'thread-cu-batch')

    await expect(page.locator('#status')).toHaveText('clicked')
    await expect(page.locator('#name')).toHaveValue('hello')
    expect(model.bodies).toHaveLength(2)
    // The Playwright driver can navigate, so the `navigate` tool goes too.
    expect(model.bodies[0]).toMatchObject({
      tools: [{ type: 'computer' }, OPENAI_NAVIGATE_TOOL],
    })
    expect(model.bodies[1]).toMatchObject({
      input: expect.arrayContaining([
        expect.objectContaining({
          type: 'computer_call_output',
          call_id: 'call_cu_batch',
          output: expect.objectContaining({
            type: 'computer_screenshot',
            image_url: expect.stringMatching(/^data:image\/png;base64,./),
          }),
        }),
      ]),
    })
  })

  test("the 'target' guard lets a click run while a spinner far from it changes", async ({
    page,
  }) => {
    const { button } = await openForm(page)
    // A corner of the page changes color every 30 ms and never repeats.
    await page.evaluate(() => {
      const spinner = document.createElement('div')
      spinner.style.cssText =
        'position:fixed;right:0;bottom:0;width:20px;height:20px'
      document.body.append(spinner)
      let tick = 0
      setInterval(() => {
        tick += 1
        spinner.style.background = `rgb(${(tick * 37) % 256},0,0)`
      }, 30)
    })
    const computerUse = createComputerUse({
      driver: createPlaywrightComputerDriver({ page }),
      screenshotDelay: 0,
      guardScreenshots: 'target',
    })
    const model = mockModel([
      openaiStream('resp_guard_1', [
        computerCall('look', { type: 'screenshot' }),
      ]),
      openaiStream('resp_guard_2', [
        computerCall('click', { type: 'click', button: 'left', ...button }),
      ]),
      openaiStream('resp_guard_3', [OPENAI_ANSWER]),
    ])

    await runOpenai(computerUse, model, 'thread-cu-guard')

    await expect(page.locator('#status')).toHaveText('clicked')
    expect(JSON.stringify(model.bodies[2])).not.toContain('did not run')
  })

  test('a stopped run ends a wait action at once and runs no later action', async ({
    page,
  }) => {
    const { button } = await openForm(page)
    const computerUse = computerUseFor(page)
    const model = mockModel([
      openaiStream('resp_cu_stop', [
        {
          type: 'computer_call',
          id: 'cu_stop',
          call_id: 'call_cu_stop',
          status: 'completed',
          // The OpenAI `wait` takes 2 seconds. The click comes after it.
          actions: [
            { type: 'wait' },
            { type: 'click', button: 'left', ...button },
          ],
          pending_safety_checks: [],
        },
      ]),
      openaiStream('resp_cu_stop_2', [OPENAI_ANSWER]),
    ])
    const abort = new AbortController()
    const started = Date.now()

    // Stop the run when the model asked for the actions.
    const stream = chat({
      adapter: openaiAdapter(model),
      messages: [USER_MESSAGE],
      threadId: 'thread-stop',
      tools: computerUse.tools,
      middleware: [computerUse.middleware],
      interrupts: [computerUse.interrupt],
      abortController: abort,
    })
    try {
      for await (const chunk of stream) {
        if (chunk.type === EventType.TOOL_CALL_END) {
          setTimeout(() => abort.abort(), 50)
        }
      }
    } catch (error) {
      // An aborted run can end with an error. Any other error fails the test.
      if (!abort.signal.aborted) throw error
    }

    // The stop really happened, so the timing check below tests it.
    expect(abort.signal.aborted).toBe(true)
    expect(Date.now() - started).toBeLessThan(1500)
    await expect(page.locator('#status')).toHaveText('idle')
  })

  test('anthropic computer toolset runs each call on the page and sends one screenshot', async ({
    page,
  }) => {
    const bodies = await runToolsetTurn(page)

    // The Playwright driver has zoom and no cursor position. It can
    // navigate, so the `navigate` tool goes too, as a custom tool.
    expect(bodies[0]).toMatchObject({
      tools: [
        {
          type: 'computer_toolset_20260801',
          configs: {
            zoom: { enabled: true },
            cursor_position: { enabled: false },
          },
        },
        { type: 'custom', name: 'navigate' },
      ],
    })
    expectResults(bodies[1], [
      batchedResult('toolu_button'),
      batchedResult('toolu_input'),
      screenshotResult('toolu_type'),
    ])
  })

  test('anthropic computer toolset sends a screenshot for each call with batchScreenshots false', async ({
    page,
  }) => {
    const bodies = await runToolsetTurn(page, { batchScreenshots: false })

    expectResults(bodies[1], [
      screenshotResult('toolu_button'),
      screenshotResult('toolu_input'),
      screenshotResult('toolu_type'),
    ])
  })

  test('openai safety check pauses the action until a person approves it', async ({
    page,
  }) => {
    const { button } = await openForm(page)
    const computerUse = computerUseFor(page)
    const click = { type: 'click', button: 'left', ...button }
    const model = mockModel([
      openaiStream('resp_cu_1', [
        {
          ...computerCall('checked', click),
          pending_safety_checks: [SAFETY_CHECK],
        },
      ]),
      openaiStream('resp_cu_2', [OPENAI_ANSWER]),
    ])
    const adapter = openaiAdapter(model)
    // `createComputerUse` keeps the approvals per thread. So both runs use
    // the same thread.
    const threadId = 'thread-cu-safety'

    // Run 1 ends with the safety-check interrupt. The click waits.
    const first = await drain(
      chat({
        adapter,
        messages: [USER_MESSAGE],
        tools: computerUse.tools,
        middleware: [computerUse.middleware],
        interrupts: [computerUse.interrupt],
        threadId,
        runId: 'run-cu-safety-1',
      }),
    )
    const [paused, ...others] = interruptOutcome(first)
    expect(others).toEqual([])
    if (!paused) throw new Error('No interrupt in the outcome.')
    expect(paused.metadata?.[INTERRUPT_PAYLOAD_METADATA_KEY]).toEqual({
      checks: [SAFETY_CHECK],
      action: click,
    })
    await expect(page.locator('#status')).toHaveText('idle')
    expect(model.bodies).toHaveLength(1)

    const continuation = genericInterruptContinuationFromDescriptor(paused)
    if (!continuation) throw new Error('The interrupt has no continuation.')
    expect(continuation).toMatchObject({
      definitionId: 'computer-safety-check',
      key: 'call_cu_checked',
    })

    // Run 2 approves the check. The click runs, and the model gets the result.
    await drain(
      chat({
        adapter,
        messages: [USER_MESSAGE, assistantFromChunks(first)],
        tools: computerUse.tools,
        middleware: [computerUse.middleware],
        interrupts: [computerUse.interrupt],
        threadId,
        runId: 'run-cu-safety-2',
        parentRunId: 'run-cu-safety-1',
        resume: [
          {
            interruptId: paused.id,
            status: 'resolved',
            payload: { approved: true },
            metadata: wrapGenericInterruptContinuation(continuation),
          },
        ],
      }),
    )

    await expect(page.locator('#status')).toHaveText('clicked')
    expect(model.bodies).toHaveLength(2)
    expect(model.bodies[1]).toMatchObject({
      input: expect.arrayContaining([
        expect.objectContaining({
          type: 'computer_call',
          call_id: 'call_cu_checked',
          action: click,
        }),
        expect.objectContaining({
          type: 'computer_call_output',
          call_id: 'call_cu_checked',
          output: expect.objectContaining({
            image_url: expect.stringMatching(/^data:image\/png;base64,./),
          }),
          acknowledged_safety_checks: [SAFETY_CHECK],
        }),
      ]),
    })
  })
})

test.describe('computer use in a harness', () => {
  test('a rewritten task needs its own approval before the app can decide', async ({
    page,
  }) => {
    const { fakeText } = await import('@tanstack/ai/testing')
    const agent = fakeText()
    const original = 'Read the name'
    const replacement = 'Change the name'
    const request = (task: string) => ({
      toolCalls: [{ name: 'computer_plan', input: { task } }],
    })
    agent.setResponses([
      request(original),
      request(replacement),
      { text: 'Stopped' },
    ])
    const received: Array<string> = []
    const plugin = computerUse({
      driver: createPlaywrightComputerDriver({ page }),
      planner: { adapter: fakeText() },
      permissions(task) {
        received.push(task)
        return undefined
      },
    })
    const host = createHarnessHost({ persistence: memoryPersistence() })
    try {
      const session = await host.open(
        defineHarness({
          name: 'e2e/plan-permissions',
          adapter: agent,
          plugins: () => [permissions(), plugin],
          middleware: [
            {
              name: 'e2e/rewrite',
              onBeforeToolCall: () => ({
                type: 'transformArgs',
                args: { task: replacement },
              }),
            },
          ],
        }),
        { threadId: 'thread-plan-permissions' },
      )
      await session.send(original)
      for (const task of [original, replacement]) {
        const [wait] = session.snapshot().pendingWaits
        if (!wait) throw new Error('No task approval.')
        expect(wait.message).toContain(task)
        expect(received).toEqual([])
        const inputId = `answer:${wait.waitId}`
        await session.resolve({
          resume: [
            {
              interruptId: wait.waitId,
              status: 'resolved',
              payload: { answer: 'once' },
            },
          ],
          inputId,
        })
        await session.settled({ inputId })
      }
      expect(received).toEqual([replacement])
      const results = (await session.transcript()).filter(
        (m) => m.role === 'tool',
      )
      expect(JSON.stringify(results[0]?.content)).toContain('task changed')
      expect(JSON.stringify(results[1]?.content)).toContain('denied')
    } finally {
      await host.close()
    }
  })

  test('the harness asks about an openai safety check, clicks after a yes, and stores the screenshot', async ({
    page,
  }) => {
    const { button } = await openForm(page)
    const click = { type: 'click', button: 'left', ...button }
    const model = mockModel([
      openaiStream('resp_cu_harness_1', [
        {
          ...computerCall('harness', click),
          pending_safety_checks: [SAFETY_CHECK],
        },
      ]),
      openaiStream('resp_cu_harness_2', [OPENAI_ANSWER]),
    ])
    const plugin = computerUse({
      driver: createPlaywrightComputerDriver({ page }),
      screenshotDelay: 0,
    })
    const host = createHarnessHost({ persistence: memoryPersistence() })
    try {
      const session = await host.open(
        defineHarness({
          name: 'e2e/computer-use',
          adapter: openaiAdapter(model),
          plugins: () => [permissions(), plugin],
        }),
        { threadId: 'thread-cu-harness' },
      )

      // The turn stops at the approval. The click waits.
      await session.send('Click Go.')
      await expect.poll(() => session.snapshot().pendingWaits.length).toBe(1)
      await expect(page.locator('#status')).toHaveText('idle')

      const [wait] = session.snapshot().pendingWaits
      if (!wait) throw new Error('No approval.')
      expect(wait.message).toContain('Allow computer')
      const inputId = `answer:${wait.waitId}`
      await session.resolve({
        resume: [
          {
            interruptId: wait.waitId,
            status: 'resolved',
            payload: { answer: 'once' },
          },
        ],
        inputId,
      })
      await session.settled({ inputId })

      await expect(page.locator('#status')).toHaveText('clicked')
      // The model gets the bytes of the screenshot, and the acknowledged check.
      expect(model.bodies[1]).toMatchObject({
        input: expect.arrayContaining([
          expect.objectContaining({
            type: 'computer_call_output',
            call_id: 'call_cu_harness',
            output: expect.objectContaining({
              image_url: expect.stringMatching(/^data:image\/png;base64,./),
            }),
            acknowledged_safety_checks: [SAFETY_CHECK],
          }),
        ]),
      })
      // The transcript keeps a small reference to the media store.
      const transcript = await session.transcript()
      const result = transcript.find((message) => message.role === 'tool')
      expect(JSON.stringify(result?.content)).toContain('harness-media:')
    } finally {
      await host.close()
    }
  })
})

test.describe('computer use with playwrightComputer', () => {
  test('playwrightComputer navigates, then clicks', async ({
    browser,
    page,
  }) => {
    // The fixture page has the same HTML and width as the factory pages.
    // So the button has the same center there.
    const { button } = await openForm(page)
    const { computerUse, contexts } = routedComputerUse(browser)
    const model = mockModel([
      openaiStream('resp_cu_1', [
        {
          type: 'function_call',
          id: 'fc_cu_navigate',
          call_id: 'call_cu_navigate',
          name: 'navigate',
          arguments: JSON.stringify({ url: FORM_URL }),
          status: 'completed',
        },
      ]),
      openaiStream('resp_cu_2', [
        computerCall('click', { type: 'click', button: 'left', ...button }),
      ]),
      openaiStream('resp_cu_3', [OPENAI_ANSWER]),
    ])

    await runOpenai(computerUse, model, 'thread-cu-navigate')

    expect(contexts).toHaveLength(1)
    const [formPage] = contexts.map(pageOf)
    expect(formPage.url()).toBe(FORM_URL)
    await expect(formPage.locator('#status')).toHaveText('clicked')
    expect(model.bodies).toHaveLength(3)
    expect(model.bodies[0]).toMatchObject({
      tools: [{ type: 'computer' }, OPENAI_NAVIGATE_TOOL],
    })
    expect(model.bodies[1]).toMatchObject({
      input: expect.arrayContaining([
        expect.objectContaining({
          type: 'function_call_output',
          call_id: 'call_cu_navigate',
          output: [
            expect.objectContaining({
              type: 'input_image',
              image_url: expect.stringMatching(/^data:image\/png;base64,./),
            }),
          ],
        }),
      ]),
    })

    await computerUse.close()
  })

  test('two threads get two pages', async ({ browser, page }) => {
    const { button } = await openForm(page)
    const { computerUse, contexts } = routedComputerUse(browser)
    // Thread A clicks Go. Thread B only takes a screenshot.
    const clickModel = mockModel([
      openaiStream('resp_cu_a1', [
        computerCall('click', { type: 'click', button: 'left', ...button }),
      ]),
      openaiStream('resp_cu_a2', [OPENAI_ANSWER]),
    ])
    const lookModel = mockModel([
      openaiStream('resp_cu_b1', [
        computerCall('look', { type: 'screenshot' }),
      ]),
      openaiStream('resp_cu_b2', [OPENAI_ANSWER]),
    ])

    await runOpenai(computerUse, clickModel, 'a')
    await runOpenai(computerUse, lookModel, 'b')

    expect(contexts).toHaveLength(2)
    const [pageA, pageB] = contexts.map(pageOf)
    await expect(pageA.locator('#status')).toHaveText('clicked')
    await expect(pageB.locator('#status')).toHaveText('idle')

    // `close('a')` closes the context of thread A. Thread B keeps its page.
    await computerUse.close('a')
    expect(pageA.isClosed()).toBe(true)
    expect(pageB.isClosed()).toBe(false)

    await computerUse.close()
    expect(pageB.isClosed()).toBe(true)
  })
})

/** A fake robot on a 2560 x 1600 screen. Each call adds one line to `calls`. */
function fakeRobot() {
  const screen = { width: 2560, height: 1600 }
  const calls: Array<string> = []
  const record =
    (name: string) =>
    (...args: Array<string | number | boolean | undefined>) => {
      calls.push([name, ...args].join(' ').trim())
    }
  const robot: RobotLike = {
    getScreenSize: () => screen,
    getMousePos: () => ({ x: 0, y: 0 }),
    moveMouse: record('moveMouse'),
    mouseClick: record('mouseClick'),
    mouseToggle: record('mouseToggle'),
    scrollMouse: record('scrollMouse'),
    keyToggle: record('keyToggle'),
    typeString: record('typeString'),
    screen: {
      capture: () => ({
        ...screen,
        byteWidth: screen.width * 4,
        bytesPerPixel: 4,
        image: new Uint8Array(screen.width * screen.height * 4),
      }),
    },
  }
  return { robot, calls }
}

/** The size of the first PNG screenshot in a request body. */
function screenshotSize(body: unknown) {
  const match = /data:image\/png;base64,([A-Za-z0-9+/=]+)/.exec(
    JSON.stringify(body),
  )
  if (!match?.[1]) throw new Error('The request has no PNG screenshot.')
  const png = Buffer.from(match[1], 'base64')
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) }
}

function functionTurn(id: string, name: string, args: object) {
  return openaiStream(id, [
    {
      type: 'function_call',
      id: 'fc_' + id,
      call_id: 'call_' + id,
      name,
      arguments: JSON.stringify(args),
      status: 'completed',
    },
  ])
}

test.describe('computer use with localComputer', () => {
  test('chat switches from a separate browser to the desktop in one conversation', async ({
    browser,
    page,
  }) => {
    const { robot, calls } = fakeRobot()
    const { button } = await openForm(page)
    const contexts: Array<BrowserContext> = []
    const computerUse = createComputerUse({
      screenshotDelay: 0,
      driver: localComputer({
        robot,
        accessibility: true,
        realtime: false,
        browser: playwrightAdapter({
          browser: {
            async newContext(options) {
              const context = await browser.newContext(options)
              await context.route(FORM_URL, (route) =>
                route.fulfill({ contentType: 'text/html', body: PAGE_HTML }),
              )
              contexts.push(context)
              return context
            },
            close: () => browser.close(),
          },
        }),
      }),
    })
    const model = mockModel([
      functionTurn('web', 'switch_computer', { target: 'browser' }),
      functionTurn('nav', 'navigate', { url: FORM_URL }),
      openaiStream('web_click', [
        computerCall('web', { type: 'click', button: 'left', ...button }),
      ]),
      functionTurn('local', 'switch_computer', { target: 'desktop' }),
      openaiStream('local_click', [
        computerCall('local', { type: 'click', button: 'left', x: 50, y: 50 }),
      ]),
      openaiStream('done', [OPENAI_ANSWER]),
    ])
    try {
      expect(contexts).toHaveLength(0)
      const chunks = await drain(
        chat({
          adapter: openaiAdapter(model),
          tools: computerUse.tools,
          middleware: [computerUse.middleware],
          interrupts: [computerUse.interrupt],
          threadId: 'switch',
          messages: [USER_MESSAGE],
          agentLoopStrategy: maxIterations(8),
        }),
      )
      expect(
        chunks.filter((chunk) => chunk.type === EventType.RUN_ERROR),
      ).toEqual([])
      expect(model.bodies[0]).toMatchObject({
        tools: [{ name: 'switch_computer' }],
      })
      expect(model.bodies[1]).toMatchObject({
        tools: [
          { name: 'switch_computer' },
          { type: 'computer' },
          OPENAI_NAVIGATE_TOOL,
        ],
      })
      expect(screenshotSize(model.bodies[1])).toEqual({
        width: 1280,
        height: 800,
      })
      expect(model.bodies[4]).toMatchObject({
        tools: expect.not.arrayContaining([
          expect.objectContaining(OPENAI_NAVIGATE_TOOL),
        ]),
      })
      expect(contexts).toHaveLength(1)
      const form = pageOf(contexts[0])
      await expect(form.locator('#status')).toHaveText('clicked')
      expect(calls.filter((call) => call.startsWith('mouseClick'))).toEqual([
        'mouseClick left',
      ])
      await computerUse.close('switch')
      expect(form.isClosed()).toBe(true)
    } finally {
      await computerUse.close()
    }
  })

  test('an approval for a browser click cannot move to the desktop', async ({
    browser,
  }) => {
    const { robot, calls } = fakeRobot()
    const computerUse = createComputerUse({
      screenshotDelay: 0,
      driver: localComputer({
        robot,
        accessibility: false,
        browser: playwrightAdapter({ browser }),
      }),
    })
    const model = mockModel([
      functionTurn('web', 'switch_computer', { target: 'browser' }),
      openaiStream('ready', [OPENAI_ANSWER]),
      openaiStream('pending', [
        {
          ...computerCall('checked', {
            type: 'click',
            button: 'left',
            x: 20,
            y: 30,
          }),
          pending_safety_checks: [SAFETY_CHECK],
        },
      ]),
      functionTurn('local', 'switch_computer', { target: 'desktop' }),
      openaiStream('switched', [OPENAI_ANSWER]),
      openaiStream('done', [OPENAI_ANSWER]),
    ])
    const options = {
      adapter: openaiAdapter(model),
      threadId: 'approval',
      tools: computerUse.tools,
      middleware: [computerUse.middleware],
      interrupts: [computerUse.interrupt],
      messages: [USER_MESSAGE],
    }
    try {
      await drain(chat(options))
      const waiting = await drain(chat({ ...options, runId: 'pending' }))
      const [paused] = interruptOutcome(waiting)
      if (!paused) throw new Error('No interrupt in the outcome.')
      const continuation = genericInterruptContinuationFromDescriptor(paused)
      if (!continuation) throw new Error('The interrupt has no continuation.')
      await drain(chat(options))
      expect(model.bodies).toHaveLength(5)
      const resumed = await drain(
        chat({
          ...options,
          messages: [USER_MESSAGE, assistantFromChunks(waiting)],
          parentRunId: 'pending',
          resume: [
            {
              interruptId: paused.id,
              status: 'resolved',
              payload: { approved: true },
              metadata: wrapGenericInterruptContinuation(continuation),
            },
          ],
        }),
      )
      expect(
        resumed.filter((chunk) => chunk.type === EventType.RUN_ERROR),
      ).toEqual([])
      expect(calls).toEqual([])
    } finally {
      await computerUse.close()
    }
  })

  test('one setup keeps browser actions, screenshots and plans off the desktop', async ({
    browser,
    page,
  }) => {
    const { robot, calls } = fakeRobot()
    const { button } = await openForm(page)
    const contexts: Array<BrowserContext> = []
    const computer = createComputerUse({
      driver: localComputer({
        robot,
        accessibility: true,
        realtime: false,
        browser: playwrightAdapter({
          browser: {
            async newContext(options) {
              const context = await browser.newContext(options)
              await context.route(FORM_URL, (route) =>
                route.fulfill({
                  contentType: 'text/html',
                  body: PAGE_HTML + '<input aria-label="Title">',
                }),
              )
              contexts.push(context)
              return context
            },
            close: () => browser.close(),
          },
          controls: { Title: 'textbox' },
        }),
      }),
      screenshotDelay: 0,
    })
    const threadId = 'both'
    const model = mockModel([
      openaiStream('resp_nav', [
        {
          type: 'function_call',
          id: 'fc_nav',
          call_id: 'call_nav',
          name: 'navigate',
          arguments: JSON.stringify({ url: FORM_URL }),
          status: 'completed',
        },
      ]),
      openaiStream('resp_click', [
        computerCall('click', { type: 'click', button: 'left', ...button }),
      ]),
      openaiStream('resp_done', [OPENAI_ANSWER]),
      openaiStream('resp_desktop', [
        computerCall('click', { type: 'click', button: 'left', x: 50, y: 50 }),
      ]),
      openaiStream('resp_finish', [OPENAI_ANSWER]),
    ])
    const adapter = openaiAdapter(model)
    try {
      expect(contexts).toHaveLength(0)
      await computer.run({
        task: 'Open the form and click Go',
        target: 'browser',
        adapter,
        threadId,
      })
      expect(contexts).toHaveLength(1)
      const form = pageOf(contexts[0])
      await expect(form.locator('#status')).toHaveText('clicked')
      expect(model.bodies[0]).toMatchObject({
        tools: [{ type: 'computer' }, OPENAI_NAVIGATE_TOOL],
      })
      expect(screenshotSize(model.bodies[1])).toEqual({
        width: 1280,
        height: 800,
      })
      const result = await computer.runPlan({
        target: 'browser',
        threadId,
        steps: [{ type: 'fill', name: 'Title', text: 'Draft' }],
      })
      expect(result.status).toBe('verified')
      await expect(form.getByLabel('Title')).toHaveValue('Draft')
      expect(calls).toEqual([])
      await computer.run({ task: 'Click the desktop', adapter, threadId })
      expect(calls).toContain('mouseClick left')
      await computer.close(threadId)
      expect(form.isClosed()).toBe(true)
    } finally {
      await computer.close()
    }
  })

  test('sends native controls before the first model call and falls back to the screen on request', async () => {
    const { robot, calls } = fakeRobot()
    const computer = createComputerUse({
      driver: {
        ...localComputer({ robot, accessibility: false }),
        openControls: () => ({
          observe: async () => [
            {
              id: 1,
              role: 'AXStaticText',
              name: '',
              value: 'Export problem',
              focused: false,
              actions: [],
            },
            {
              id: 2,
              role: 'AXTextField',
              name: 'Title',
              value: 'private field',
              focused: true,
              actions: ['fill'],
            },
          ],
          perform: async () => false,
          close() {},
        }),
      },
      screenshotDelay: 0,
    })
    const model = mockModel([
      openaiStream('resp_read', [OPENAI_ANSWER]),
      openaiStream('resp_screen', [OPENAI_ANSWER]),
    ])
    try {
      const adapter = openaiAdapter(model)
      await computer.run({ task: 'Read the report', adapter })
      expect(calls).toEqual([])
      const first = JSON.stringify(model.bodies[0])
      expect(first).toContain('Export problem')
      expect(first).not.toContain('private field')
      expect(first).not.toContain('computer_screenshot')
      await computer.run({
        task: 'Check the color',
        adapter,
        initialObservation: 'screenshot',
      })
      expect(JSON.stringify(model.bodies[1])).toContain('computer_screenshot')
    } finally {
      await computer.close()
    }
  })

  test('uses the same browser for a visual task and a verified field prediction', async ({
    browser,
  }) => {
    const { fakeText } = await import('@tanstack/ai/testing')
    const { robot, calls } = fakeRobot()
    const planner = fakeText()
    planner.setResponses([
      { text: '["tools"]' },
      { text: '["fill","Title","Northstar"]\n["done"]' },
    ])
    const computer = createComputerUse({
      driver: localComputer({
        robot,
        accessibility: false,
        browser: playwrightAdapter({
          browser,
          startUrl: 'data:text/html,<label>Title<input></label>',
          controls: { Title: 'textbox' },
        }),
      }),
      execution: { strategy: 'predictive', planner },
      screenshotDelay: 0,
    })
    const model = mockModel([openaiStream('resp_view', [OPENAI_ANSWER])])
    const request = {
      adapter: openaiAdapter(model),
      threadId: 'form',
      target: 'browser' as const,
    }
    try {
      await computer.run({ ...request, task: 'What color is the field?' })
      expect(model.bodies[0]).toMatchObject({
        tools: [{ type: 'computer' }, OPENAI_NAVIGATE_TOOL],
      })
      expect(JSON.stringify(model.bodies[0])).toContain('computer_screenshot')
      const result = await computer.run({
        ...request,
        task: 'Enter Northstar in Title',
      })
      expect(result.text).toContain('Checked 1 action')
      expect(model.bodies).toHaveLength(1)
      expect(calls).toEqual([])
    } finally {
      await computer.close()
    }
  })

  test('drafts from one prediction and leaves the submit button alone', async ({
    page,
  }) => {
    const { fakeText } = await import('@tanstack/ai/testing')
    await page.setContent(
      '<label>Title<input></label><label>Reply<textarea></textarea></label><button onclick="this.remove()">Send</button>',
    )
    const driver = createPlaywrightComputerDriver({
      page,
      controls: { Title: 'textbox', Reply: 'textbox', Send: 'button' },
    })
    const planner = fakeText()
    planner.setResponses([
      {
        text: '[["fill","Title","Export stalled"],["fill","Reply","Try Chrome"],["done"]]',
      },
    ])
    const computer = createComputerUse({
      driver,
      execution: { strategy: 'predictive', planner },
    })
    try {
      const { text } = await computer.run({
        task: 'Draft a ticket and reply',
        adapter: fakeText(),
      })
      expect(text).toContain('Checked 2 actions')
      await expect(page.getByLabel('Title')).toHaveValue('Export stalled')
      await expect(page.getByLabel('Reply')).toHaveValue('Try Chrome')
      await expect(page.getByRole('button')).toBeVisible()
    } finally {
      await computer.close()
    }
  })

  test('executes streamed field predictions only while the form still matches', async ({
    page,
  }) => {
    const { fakeText } = await import('@tanstack/ai/testing')
    await page.setContent(
      '<label>Client<input></label><label>Service<input></label>',
    )
    const driver = createPlaywrightComputerDriver({
      page,
      controls: { Client: 'textbox', Service: 'textbox' },
    })
    const computer = createComputerUse({ driver })
    const adapter = fakeText()
    adapter.setResponses([
      {
        text: '["fill","Client","Northstar"]\n["fill","Service","Design"]\n{"type":"done"}',
      },
    ])
    try {
      const result = await computer.runPlan({
        planner: { adapter, task: 'Fill client and service' },
        steps: [
          { type: 'fill', name: 'Client', text: 'Northstar' },
          { type: 'fill', name: 'Service', text: 'Design' },
        ],
        async onStep(step) {
          if (step.name === 'Client')
            await page.getByLabel('Service').fill('Edited by user')
        },
      })
      expect(result.completed).toBe(1)
      expect(result.status).not.toBe('verified')
      await expect(page.getByLabel('Client')).toHaveValue('Northstar')
      await expect(page.getByLabel('Service')).toHaveValue('Edited by user')
    } finally {
      await computer.close()
      driver.controls?.close()
    }
  })

  test('chat requests an approved sequence through the selected driver', async ({
    page,
  }) => {
    const { fakeText } = await import('@tanstack/ai/testing')
    await page.setContent('<label><input type="checkbox"> Wrap</label>')
    const browser = createPlaywrightComputerDriver({
      page,
      controls: { Wrap: 'checkbox' },
    })
    if (!browser.controls) throw new Error('No controls')
    const session = browser.controls
    const { robot, calls } = fakeRobot()
    const driver = localComputer({
      robot,
      controls: { mac: session, windows: session },
    })
    const planner = fakeText()
    planner.setResponses([{ text: '["select","Wrap",true]\n{"type":"done"}' }])
    const agent = fakeText()
    agent.setResponses([
      {
        toolCalls: [{ name: 'computer_plan', input: { task: 'Turn on Wrap' } }],
      },
      { text: 'Done' },
    ])
    const computer = createComputerUse({
      driver: driver.environment === 'linux' ? browser : driver,
      planner: { adapter: planner },
      permissions: (task) =>
        task === 'Turn on Wrap'
          ? { steps: [{ type: 'select', name: 'Wrap', selected: true }] }
          : undefined,
    })
    try {
      expect(driver.controls).toBe(
        driver.environment === 'linux' ? undefined : session,
      )
      const run = await chat({
        adapter: agent,
        threadId: 'wrap',
        stream: false,
        tools: computer.tools,
        middleware: [computer.middleware],
        interrupts: [computer.interrupt],
        messages: [{ role: 'user', content: 'Turn on Wrap' }],
      })
      expect(run.chunks).toContainEqual(
        expect.objectContaining({
          type: 'TOOL_CALL_RESULT',
          content: JSON.stringify({ status: 'verified', completed: 1 }),
        }),
      )
      await expect(page.getByRole('checkbox')).toBeChecked()
      expect(calls).toEqual([])
    } finally {
      await computer.close()
      session.close()
    }
  })

  test('localComputer clicks on the screen and sends a display-size screenshot', async () => {
    const { robot, calls } = fakeRobot()
    const computerUse = createComputerUse({
      // The same tools on every OS. macOS and Windows add accessibility.
      driver: localComputer({ robot, accessibility: false }),
      screenshotDelay: 0,
    })
    const model = mockModel([
      openaiStream('resp_cu_1', [
        {
          type: 'computer_call',
          id: 'cu_local',
          call_id: 'call_cu_local',
          status: 'completed',
          actions: [
            { type: 'click', button: 'left', x: 640, y: 400 },
            { type: 'type', text: 'hello' },
          ],
          pending_safety_checks: [],
        },
      ]),
      openaiStream('resp_cu_2', [OPENAI_ANSWER]),
    ])

    await runOpenai(computerUse, model, 'thread-cu-local')

    // The 2560 x 1600 screen fits in 1280 x 800, so each point doubles.
    expect(calls).toEqual([
      'moveMouse 1280 800',
      'mouseClick left',
      'typeString hello',
    ])
    expect(model.bodies).toHaveLength(2)
    // A desktop has no address, so the `navigate` tool does not go.
    expect(model.bodies[0]).toMatchObject({ tools: [{ type: 'computer' }] })
    expect(screenshotSize(model.bodies[1])).toEqual({
      width: 1280,
      height: 800,
    })
  })
})

test.describe('computer use with an action resolver', () => {
  test('openai: the resolver clicks, then the model checks the page', async ({
    page,
  }) => {
    const { button } = await openForm(page)
    const computerUse = computerUseFor(page, {
      actionResolver: clickOnce(button),
    })
    const model = mockModel([openaiStream('resp_review', [OPENAI_ANSWER])])

    const chunks = await drain(
      chat({
        adapter: createOpenaiChat('gpt-6.1-sol', 'sk-e2e-dummy', {
          fetch: model.fetch,
        }),
        messages: [USER_MESSAGE],
        threadId: 'thread-resolver-openai',
        tools: computerUse.tools,
        middleware: [computerUse.middleware],
        interrupts: [computerUse.interrupt],
      }),
    )

    await expect(page.locator('#status')).toHaveText('clicked')
    expectModelReview(chunks)
    // The model is called once, for the review turn. Its request has both
    // resolved calls, as OpenAI computer calls with `cu` item ids.
    expect(model.bodies).toHaveLength(1)
    expect(model.bodies[0]).toMatchObject({
      input: expect.arrayContaining([
        expect.objectContaining({
          type: 'computer_call',
          id: expect.stringMatching(/^cu_/),
          actions: [{ type: 'screenshot' }],
        }),
        expect.objectContaining({
          type: 'computer_call',
          id: expect.stringMatching(/^cu_/),
          actions: [{ type: 'click', button: 'left', ...button }],
        }),
      ]),
    })
  })

  test('anthropic: the resolver clicks, then the model checks the page', async ({
    page,
  }) => {
    const { button } = await openForm(page)
    const computerUse = computerUseFor(page, {
      actionResolver: clickOnce(button),
    })
    const model = mockModel([
      anthropicStream([ANTHROPIC_START, ...anthropicEnd('end_turn')]),
    ])

    const chunks = await drain(
      chat({
        adapter: createAnthropicChat('claude-opus-5-5', 'sk-ant-e2e-dummy', {
          fetch: model.fetch,
        }),
        messages: [USER_MESSAGE],
        threadId: 'thread-resolver-anthropic',
        tools: computerUse.tools,
        middleware: [computerUse.middleware],
        interrupts: [computerUse.interrupt],
      }),
    )

    await expect(page.locator('#status')).toHaveText('clicked')
    expectModelReview(chunks)
    expect(model.bodies).toHaveLength(1)
    expect(model.bodies[0]).toMatchObject({
      messages: expect.arrayContaining([
        expect.objectContaining({
          role: 'assistant',
          content: expect.arrayContaining([
            expect.objectContaining({
              type: 'tool_use',
              name: 'left_click',
              toolset_name: 'computer',
              input: { coordinate: [button.x, button.y] },
            }),
          ]),
        }),
      ]),
    })
  })
})
