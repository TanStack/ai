import { readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { chromium } from '@playwright/test'
import { chat, EventType, maxIterations } from '@tanstack/ai'
import {
  createPlaywrightComputerDriver,
  findBrowserControl,
} from '@tanstack/ai-computer-playwright'
import {
  createComputerUse,
  settleScreenshot as settle,
} from '@tanstack/ai-computer-use'
import { createAnthropicChat } from '@tanstack/ai-anthropic'
import { createOpenaiChat, openaiText } from '@tanstack/ai-openai'
import { z } from 'zod'
import { fastResolver, visionChoice } from './fast.ts'
import { watchScreen } from './screen.ts'
import { openSharedSocket, responsesSocket } from './socket.ts'
import {
  controlTasks,
  loadTask,
  plans,
  scriptedModel,
  scriptedTurns,
  tasks as originalTasks,
} from './tasks.ts'
import type { FastDecision } from './fast.ts'
import type { Task } from './tasks.ts'
import type { Browser } from '@playwright/test'

const { values } = parseArgs({
  options: {
    accessibility: { type: 'boolean', default: false },
    suite: { type: 'string', default: 'original' },
    runs: { type: 'string', default: '4' },
    delay: { type: 'string' },
    mode: { type: 'string', default: 'baseline' },
    wait: { type: 'string', default: 'fixed' },
    quiet: { type: 'string', default: '150' },
    'max-wait': { type: 'string', default: '1500' },
    'model-ms': { type: 'string', default: '0' },
    out: { type: 'string' },
    compare: { type: 'string' },
    headed: { type: 'boolean', default: false },
    live: { type: 'boolean', default: false },
    plan: { type: 'string', default: 'single' },
    fast: { type: 'boolean', default: false },
    vision: { type: 'boolean', default: false },
    chain: { type: 'boolean', default: false },
    'fast-ms': { type: 'string' },
    'wait-for-change': { type: 'boolean', default: false },
    model: { type: 'string' },
    reasoning: { type: 'string' },
  },
})
const suite = z.enum(['original', 'controls']).parse(values.suite)
const tasks = suite === 'controls' ? controlTasks : originalTasks
const ms = z.coerce.number().int().min(0).max(10000)
const runs = z.coerce.number().int().min(1).max(100).parse(values.runs)
const mode = z
  .enum(['baseline', 'socket', 'realtime', 'stream'])
  .parse(values.mode)
const realtime = mode === 'realtime' || mode === 'stream'
if (realtime && values.delay !== undefined)
  throw new Error('Omit --delay with --mode realtime or stream.')
if (values['wait-for-change'] && !realtime)
  throw new Error('Use --wait-for-change with --mode realtime or stream.')
const screenshotDelay = realtime ? 0 : ms.parse(values.delay ?? '250')
const modelMs = ms.parse(values['model-ms'])
const fastMs = ms.parse(values['fast-ms'] ?? '30')
if (
  values.vision &&
  (values.fast ||
    values['fast-ms'] !== undefined ||
    !process.env.OPENAI_API_KEY?.trim())
)
  throw new Error('Use --vision with OPENAI_API_KEY and no simulated resolver.')
if (values.chain && !values.fast && !values.vision)
  throw new Error('Use --chain with --fast or --vision.')
// `fixed` sleeps `--delay` after each action. `adaptive` captures until the
// frame differs from the last one the model saw and holds still for
// `--quiet` ms, up to `--max-wait` ms.
const wait = z.enum(['fixed', 'adaptive']).parse(values.wait)
const adaptive = {
  quietMs: ms.parse(values.quiet),
  maxMs: ms.parse(values['max-wait']),
  pollMs: 30,
}
const model = z
  .enum(['gpt-6.3-astra', 'gpt-6.1-terra', 'gpt-6-luna'])
  .parse(values.model ?? 'gpt-6.3-astra')
const reasoning = z.enum(['low', 'off']).optional().parse(values.reasoning)
if (!values.live && (values.model || reasoning))
  throw new Error('Model selection requires --live')
if (model === 'gpt-6.3-astra' && reasoning === 'off')
  throw new Error('Use low reasoning for Astra')
if (values.live && (modelMs || !process.env.OPENAI_API_KEY)) {
  throw new Error(
    'Use --live with OPENAI_API_KEY and no simulated model delay.',
  )
}
const scriptedPlan = z.enum(plans).parse(values.plan)
if (mode !== 'baseline' && scriptedPlan === 'calls')
  throw new Error('Responses sockets require an OpenAI plan.')
if (realtime && wait === 'adaptive')
  throw new Error('Choose either continuous capture or adaptive waiting.')
if (values.live && scriptedPlan !== 'single') {
  throw new Error('A live model picks its own batches. Remove --plan.')
}
// Not in `settings`, so a batch run can compare with a single-action baseline.
const plan = values.live ? 'model' : scriptedPlan

/** The actions of one computer call, not counting screenshot requests. */
function actionCount(args: string) {
  const { action, actions } = JSON.parse(args)
  // An Anthropic action is a string. An OpenAI action is an object.
  const list: Array<string | { type?: string }> = actions ?? [action]
  return list.filter(
    (item) => (typeof item === 'string' ? item : item?.type) !== 'screenshot',
  ).length
}

/**
 * The time that at least one tool ran. The calls of one turn start together
 * and wait in the computer queue, so their durations overlap.
 */
function busyMs(tools: Array<{ start: number; end: number }>) {
  const sorted = [...tools].sort((a, b) => a.start - b.start)
  let total = 0
  let until = -Infinity
  for (const { start, end } of sorted) {
    total += Math.max(0, end - Math.max(start, until))
    until = Math.max(until, end)
  }
  return total
}

type Socket = Awaited<ReturnType<typeof responsesSocket>>
const lifetime = new AbortController()
let shared: Socket | undefined

async function run(browser: Browser, task: Task, trial: number) {
  const page = await browser.newPage({
    viewport: { width: 800, height: 480 },
    offline: true,
  })
  const driver = createPlaywrightComputerDriver({ page })
  const captures: Array<{ ms: number; bytes: number }> = []
  const tools: Array<{ start: number; end: number; ok: boolean }> = []
  // Frames sent to the model, and adaptive waits that ended with no change.
  const frames: Array<{ waitMs: number; idle: boolean }> = []
  // The actions of each model turn.
  const batches: Array<number> = []
  const decisions: Array<FastDecision> = []
  let seen: Uint8Array | undefined
  let turns = 0
  const abortController = new AbortController()
  const stop = () => abortController.abort()
  const interrupt = () => {
    process.exitCode = 130
    stop()
    lifetime.abort()
  }
  const capture: typeof driver.screenshot = async (options) => {
    const start = performance.now()
    const frame = await driver.screenshot(options)
    captures.push({ ms: performance.now() - start, bytes: frame.byteLength })
    return frame
  }
  let screen: ReturnType<typeof watchScreen> | undefined
  let socket: Socket | undefined
  let computer: ReturnType<typeof createComputerUse> | undefined
  try {
    await loadTask(page, task, trial)
    const start = performance.now()
    let error: string | undefined
    const timeout = setTimeout(stop, 60000)
    process.once('SIGINT', interrupt)
    try {
      if (realtime)
        screen = watchScreen(
          capture,
          abortController,
          page,
          mode === 'stream'
            ? 'stream'
            : values.accessibility
              ? 'manual'
              : 'poll',
        )
      if (mode === 'stream' && values.live) {
        if (!shared?.nextTask())
          shared = await openSharedSocket(
            lifetime.signal,
            abortController.signal,
          )
        socket = shared
      } else if (mode !== 'baseline')
        socket = await responsesSocket(
          abortController.signal,
          values.live
            ? undefined
            : scriptedTurns(page, task, modelMs, scriptedPlan, trial),
        )
      const resolve =
        values.fast || values.vision
          ? fastResolver({
              page,
              prompt: task.prompt,
              fastMs,
              decisions,
              chain: values.chain,
              choose: values.vision ? visionChoice : undefined,
            })
          : undefined
      // Only act on an explicit named control. A visual instruction such
      // as "green button" still needs a screenshot.
      const match = /^Click the "([^"]+)" (button|link|checkbox)\.$/.exec(
        task.prompt,
      )
      const target = match
        ? {
            name: match[1],
            role: z.enum(['button', 'link', 'checkbox']).parse(match[2]),
          }
        : task.prompt.startsWith('Click Start.')
          ? { name: 'Start', role: 'button' as const }
          : undefined
      let tried = false
      let pendingClick: { x: number; y: number } | undefined
      computer = createComputerUse({
        screenshotDelay: wait === 'fixed' ? screenshotDelay : 0,
        driver: {
          ...driver,
          navigate: undefined,
          async screenshot(options) {
            const waitStart = performance.now()
            const { frame, idle } = screen
              ? { frame: await screen.screenshot(), idle: false }
              : wait === 'fixed'
                ? { frame: await capture(options), idle: false }
                : await settle(() => capture(options), {
                    ...adaptive,
                    seen,
                    signal: options?.signal,
                  })
            seen = frame
            frames.push({ waitMs: performance.now() - waitStart, idle })
            return frame
          },
        },
        maxResolvedActions: values.chain ? 2 : 1,
        maxResolvedTurns: values.chain ? 4 : 3,
        actionResolver:
          values.accessibility || resolve
            ? async (input) => {
                if (values.accessibility && target && !tried) {
                  tried = true
                  const began = performance.now()
                  const point = await findBrowserControl({
                    page,
                    ...target,
                    signal: input.signal,
                  })
                  if (point) {
                    pendingClick = point
                    decisions.push({
                      source: 'accessibility',
                      reason: 'accessibility',
                      resolved: true,
                      ms: performance.now() - began,
                    })
                    return { type: 'click', ...point }
                  }
                }
                return resolve?.({
                  ...input,
                  screenshot: screen?.preview ?? input.screenshot,
                })
              }
            : undefined,
      })
      const fetch =
        socket?.fetch ?? scriptedModel(page, task, modelMs, scriptedPlan, trial)
      const adapter = socket
        ? createOpenaiChat(model, 'socket', { fetch, maxRetries: 0 })
        : values.live
          ? openaiText(model)
          : scriptedPlan === 'calls'
            ? createAnthropicChat('claude-opus-5-5', 'scripted', { fetch })
            : createOpenaiChat(model, 'scripted', { fetch })
      const stream = chat({
        adapter,
        reasoning,
        ...(values.live && {
          modelOptions: { store: false, max_output_tokens: 1024 },
        }),
        messages: [{ role: 'user', content: task.prompt }],
        threadId: task.name + '-' + trial,
        tools: computer.tools,
        interrupts: [computer.interrupt],
        middleware: [
          computer.middleware,
          {
            name: 'benchmark',
            onBeforeToolCall(_, info) {
              if (values['wait-for-change'])
                return screen?.waitForChange(info.args)
            },
            async onGuardToolCall(_, info) {
              if (pendingClick && target) {
                const old = pendingClick
                pendingClick = undefined
                const now = await findBrowserControl({
                  page,
                  ...target,
                  signal: abortController.signal,
                })
                if (!now || old.x !== now.x || old.y !== now.y) {
                  abortController.abort(
                    new Error('Accessibility target changed'),
                  )
                  return {
                    type: 'abort' as const,
                    reason: 'Accessibility target changed',
                  }
                }
              }
              return screen?.guard(info.args)
            },
            onIteration() {
              turns++
              batches.push(0)
            },
            onAfterToolCall(_, info) {
              const end = performance.now()
              tools.push({ start: end - info.duration, end, ok: info.ok })
              if (info.toolName === 'computer') {
                batches[batches.length - 1] += actionCount(
                  info.toolCall.function.arguments,
                )
              }
            },
          },
        ],
        agentLoopStrategy: maxIterations(values.live ? 8 : 40),
        abortController,
      })
      for await (const event of stream) {
        if (event.type === EventType.RUN_ERROR) throw new Error(event.message)
      }
    } catch (cause) {
      error = String(cause)
    } finally {
      clearTimeout(timeout)
      process.off('SIGINT', interrupt)
    }
    if (process.exitCode === 130) throw new Error('Benchmark stopped')
    const totalMs = performance.now() - start
    const { done, reactionMs } = await page
      .locator('main')
      .evaluate((area) => ({
        done: area.textContent === 'Done',
        reactionMs: area.dataset.reaction
          ? Number(area.dataset.reaction)
          : null,
      }))
    if (abortController.signal.aborted) {
      error ??= String(abortController.signal.reason)
    }
    const ok =
      done &&
      !error &&
      !abortController.signal.aborted &&
      tools.every((tool) => tool.ok)
    if (!ok) console.error(task.name, trial, error ?? 'Task failed')
    return {
      task: task.name,
      trial,
      ok,
      error,
      totalMs,
      reactionMs,
      nonToolMs: totalMs - busyMs(tools),
      turns,
      batches,
      decisions,
      tools,
      frames,
      captures,
      screen: screen?.stats,
      connectMs: socket?.connectMs,
      requests: socket?.requests,
    }
  } finally {
    stop()
    await screen?.done
    await computer?.close()
    await page.close()
  }
}

const browser = await chromium.launch({ headless: !values.headed })
const samples: Array<Awaited<ReturnType<typeof run>>> = []
const settings = {
  version: 1,
  ...(suite === 'controls' && { suite }),
  runs,
  model: values.live ? model : 'scripted',
  reasoning,
  modelMs,
  headed: values.headed,
  chromium: browser.version(),
}
const summary = z.object({
  task: z.string(),
  passed: z.number(),
  medianMs: z.number().nullable(),
})
let before: Array<z.infer<typeof summary>> = []
try {
  if (values.compare) {
    const report = JSON.parse(readFileSync(values.compare, 'utf8'))
    if (JSON.stringify(report.settings) !== JSON.stringify(settings)) {
      throw new Error(
        'Use the same run count, model, simulated latency, and browser as the baseline.',
      )
    }
    before = summary.array().parse(report.summary)
  }
  console.log({
    ...settings,
    screenshotDelay,
    wait,
    plan,
    ...(wait === 'adaptive' && adaptive),
    ...(values.fast && { fastMs }),
    accessibility: values.accessibility,
    vision: values.vision,
    chain: values.chain,
    mode,
    waitForChange: values['wait-for-change'],
  })
  for (let i = 0; i < runs; i++) {
    for (const task of tasks) samples.push(await run(browser, task, i))
  }
} finally {
  lifetime.abort()
  await browser.close()
}

function median(numbers: Array<number>) {
  if (!numbers.length) return null
  numbers.sort((a, b) => a - b)
  const mid = Math.floor(numbers.length / 2)
  return Math.round(
    (numbers[mid] + numbers[Math.floor((numbers.length - 1) / 2)]) / 2,
  )
}

const resolvedCount = (decisions: Array<FastDecision>, resolved: boolean) =>
  decisions.filter((d) => d.resolved === resolved).length
const results = tasks.map(({ name }) => {
  const passed = samples.filter((s) => s.task === name && s.ok)
  const previous = before.find((r) => r.task === name)
  const medianMs = median(passed.map((s) => s.totalMs))
  const comparable = previous?.passed === runs && passed.length === runs
  return {
    task: name,
    passed: passed.length,
    medianMs,
    reactionMs: median(passed.flatMap((s) => s.reactionMs ?? [])),
    ...(mode !== 'baseline' && {
      connectMs: median(passed.flatMap((s) => s.connectMs ?? [])),
      clickMs: median(
        passed.flatMap(
          (s) =>
            s.requests?.flatMap((r) =>
              r.actions?.includes('click') ? (r.computerCallMs ?? []) : [],
            ) ?? [],
        ),
      ),
    }),
    ...(values.accessibility && {
      axHits: passed.filter((s) =>
        s.decisions.some((d) => d.source === 'accessibility'),
      ).length,
      axMs: median(
        passed.flatMap((s) =>
          s.decisions
            .filter((d) => d.source === 'accessibility')
            .map((d) => d.ms),
        ),
      ),
    }),
    nonToolMs: median(passed.map((s) => s.nonToolMs)),
    turns: median(passed.map((s) => s.turns)),
    // Each turn is a model call or a resolved turn, also in a live run.
    reasoningCalls: median(
      passed.map((s) => s.turns - resolvedCount(s.decisions, true)),
    ),
    ...(values.vision && {
      visionCalls: median(
        passed.map(
          (s) => s.decisions.filter((d) => d.apiMs !== undefined).length,
        ),
      ),
      visionMs: median(
        passed.flatMap((s) => s.decisions.flatMap((d) => d.apiMs ?? [])),
      ),
      visionErrors: samples
        .filter((s) => s.task === name)
        .flatMap((s) => s.decisions)
        .filter((d) => d.apiMs !== undefined && !d.choice).length,
    }),
    fastCalls: median(
      passed.map(
        (s) =>
          s.decisions.filter((d) => d.source === 'fast' && d.resolved).length,
      ),
    ),
    handedOver: median(passed.map((s) => resolvedCount(s.decisions, false))),
    frames: median(passed.map((s) => s.frames.length)),
    idle: median(passed.map((s) => s.frames.filter((f) => f.idle).length)),
    shots: median(passed.map((s) => s.captures.length)),
    ...(mode === 'stream' && {
      streamed: median(passed.map((s) => s.screen?.streamed ?? 0)),
    }),
    actions: median(passed.map((s) => s.batches.reduce((a, n) => a + n, 0))),
    // Actions that ran with no new screenshot before them.
    predicted: median(
      passed.map((s) => s.batches.reduce((a, n) => a + Math.max(0, n - 1), 0)),
    ),
    captureMs: median(
      passed.map((s) => s.captures.reduce((sum, c) => sum + c.ms, 0)),
    ),
    toolMs: median(passed.map((s) => busyMs(s.tools))),
    ...(values.compare && {
      beforePassed: previous?.passed,
      beforeMs: previous?.medianMs,
      deltaMs:
        comparable && medianMs !== null && previous.medianMs !== null
          ? medianMs - previous.medianMs
          : null,
    }),
  }
})
console.table(results)

// An estimate, not a measurement: each fast answer saves one reasoning call
// and costs the time measured in the fast model. Polling and frame timing can
// differ between runs, and this table leaves them out.
const breakEven = values.fast
  ? tasks.map(({ name }) => {
      const passed = samples.filter((s) => s.task === name && s.ok)
      const fast = passed.map((s) =>
        s.decisions.filter((d) => d.source === 'fast'),
      )
      const hits = median(fast.map((attempts) => resolvedCount(attempts, true)))
      const costMs = median(
        fast.map((attempts) => attempts.reduce((sum, d) => sum + d.ms, 0)),
      )
      if (!hits || costMs === null)
        return { task: name, breakEvenModelMs: null }
      const savedMs = (reasoningMs: number) => hits * reasoningMs - costMs
      return {
        task: name,
        fastCostMs: costMs,
        breakEvenModelMs: Math.round(costMs / hits),
        savedAt50: savedMs(50),
        savedAt200: savedMs(200),
        savedAt1000: savedMs(1000),
        savedAt3000: savedMs(3000),
      }
    })
  : undefined
if (breakEven) {
  console.log(
    'Estimate with the same turns as this run, not a measured break-even. Compare runs at each model delay to measure it.',
  )
  console.table(breakEven)
}
if (values.out) {
  writeFileSync(
    values.out,
    JSON.stringify(
      {
        settings,
        screenshotDelay,
        wait,
        adaptive,
        plan,
        accessibility: values.accessibility,
        chain: values.chain,
        decider: values.vision
          ? { mode: 'vision', model: 'gpt-6-luna' }
          : values.fast
            ? { mode: 'fast', fastMs }
            : { mode: 'reasoning' },
        summary: results,
        breakEven,
        mode,
        waitForChange: values['wait-for-change'],
        samples,
      },
      null,
      2,
    ) + '\n',
  )
}
if (samples.some((s) => !s.ok)) process.exitCode = 1
