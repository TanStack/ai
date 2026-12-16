import { readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { chromium } from '@playwright/test'
import { chat, EventType, maxIterations } from '@tanstack/ai'
import { createPlaywrightComputerDriver } from '@tanstack/ai-computer-playwright'
import { createComputerUse } from '@tanstack/ai-computer-use'
import { createAnthropicChat } from '@tanstack/ai-anthropic'
import { createOpenaiChat, openaiText } from '@tanstack/ai-openai'
import { z } from 'zod'
import { settle } from './settle.ts'
import { loadTask, plans, scriptedModel, tasks } from './tasks.ts'
import type { Task } from './tasks.ts'
import type { Browser } from '@playwright/test'

const { values } = parseArgs({
  options: {
    runs: { type: 'string', default: '4' },
    delay: { type: 'string', default: '250' },
    wait: { type: 'string', default: 'fixed' },
    quiet: { type: 'string', default: '150' },
    'max-wait': { type: 'string', default: '1500' },
    'model-ms': { type: 'string', default: '0' },
    out: { type: 'string' },
    compare: { type: 'string' },
    headed: { type: 'boolean', default: false },
    live: { type: 'boolean', default: false },
    plan: { type: 'string', default: 'single' },
  },
})
const ms = z.coerce.number().int().min(0).max(10000)
const runs = z.coerce.number().int().min(1).max(100).parse(values.runs)
const screenshotDelay = ms.parse(values.delay)
const modelMs = ms.parse(values['model-ms'])
// `fixed` sleeps `--delay` after each action. `adaptive` captures until the
// frame differs from the last one the model saw and holds still for
// `--quiet` ms, up to `--max-wait` ms.
const wait = z.enum(['fixed', 'adaptive']).parse(values.wait)
const adaptive = {
  quietMs: ms.parse(values.quiet),
  maxMs: ms.parse(values['max-wait']),
  pollMs: 30,
}
const model = 'gpt-6.3-astra'
if (values.live && (modelMs || !process.env.OPENAI_API_KEY)) {
  throw new Error(
    'Use --live with OPENAI_API_KEY and no simulated model delay.',
  )
}
const scriptedPlan = z.enum(plans).parse(values.plan)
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
  let seen: Uint8Array | undefined
  let turns = 0
  async function capture(options?: { signal?: AbortSignal }) {
    const start = performance.now()
    const frame = await driver.screenshot(options)
    captures.push({ ms: performance.now() - start, bytes: frame.byteLength })
    return frame
  }
  const computer = createComputerUse({
    screenshotDelay: wait === 'fixed' ? screenshotDelay : 0,
    driver: {
      ...driver,
      navigate: undefined,
      async screenshot(options) {
        const start = performance.now()
        const { frame, idle } =
          wait === 'fixed'
            ? { frame: await capture(options), idle: false }
            : await settle(() => capture(options), {
                ...adaptive,
                seen,
                signal: options?.signal,
              })
        seen = frame
        frames.push({ waitMs: performance.now() - start, idle })
        return frame
      },
    },
  })
  try {
    await loadTask(page, task, trial)
    const fetch = scriptedModel(page, task, modelMs, scriptedPlan)
    const adapter = values.live
      ? openaiText(model)
      : scriptedPlan === 'calls'
        ? createAnthropicChat('claude-opus-5-5', 'scripted', { fetch })
        : createOpenaiChat(model, 'scripted', { fetch })
    const start = performance.now()
    let error: string | undefined
    const abortController = new AbortController()
    const timeout = setTimeout(() => abortController.abort(), 60000)
    try {
      const stream = chat({
        adapter,
        messages: [{ role: 'user', content: task.prompt }],
        threadId: task.name + '-' + trial,
        tools: computer.tools,
        interrupts: [computer.interrupt],
        middleware: [
          computer.middleware,
          {
            name: 'benchmark',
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
        agentLoopStrategy: maxIterations(40),
        abortController,
      })
      for await (const event of stream) {
        if (event.type === EventType.RUN_ERROR) throw new Error(event.message)
      }
    } catch (cause) {
      error = String(cause)
    } finally {
      clearTimeout(timeout)
    }
    const totalMs = performance.now() - start
    const { done, reactionMs } = await page
      .locator('main')
      .evaluate((area) => ({
        done: area.textContent === 'Done',
        reactionMs: area.dataset.reaction
          ? Number(area.dataset.reaction)
          : null,
      }))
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
      totalMs,
      reactionMs,
      nonToolMs: totalMs - busyMs(tools),
      turns,
      batches,
      tools,
      frames,
      captures,
    }
  } finally {
    await computer.close()
    await page.close()
  }
}

const browser = await chromium.launch({ headless: !values.headed })
const samples: Array<Awaited<ReturnType<typeof run>>> = []
const settings = {
  version: 1,
  runs,
  model: values.live ? model : 'scripted',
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
  })
  for (let i = 0; i < runs; i++) {
    for (const task of tasks) samples.push(await run(browser, task, i))
  }
} finally {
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
    nonToolMs: median(passed.map((s) => s.nonToolMs)),
    turns: median(passed.map((s) => s.turns)),
    frames: median(passed.map((s) => s.frames.length)),
    idle: median(passed.map((s) => s.frames.filter((f) => f.idle).length)),
    shots: median(passed.map((s) => s.captures.length)),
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
        summary: results,
        samples,
      },
      null,
      2,
    ) + '\n',
  )
}
if (samples.some((s) => !s.ok)) process.exitCode = 1
