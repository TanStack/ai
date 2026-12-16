import { readFileSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { chromium } from '@playwright/test'
import { chat, EventType, maxIterations } from '@tanstack/ai'
import { createPlaywrightComputerDriver } from '@tanstack/ai-computer-playwright'
import { createComputerUse } from '@tanstack/ai-computer-use'
import { createOpenaiChat, openaiText } from '@tanstack/ai-openai'
import { z } from 'zod'
import { settle } from './settle'
import { loadTask, scriptedModel, tasks } from './tasks'
import type { Task } from './tasks'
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

async function run(browser: Browser, task: Task, trial: number) {
  const page = await browser.newPage({
    viewport: { width: 800, height: 480 },
    offline: true,
  })
  const driver = createPlaywrightComputerDriver({ page })
  const captures: Array<{ ms: number; bytes: number }> = []
  const tools: Array<{ ms: number; ok: boolean }> = []
  // Frames sent to the model, and adaptive waits that ended with no change.
  const frames: Array<{ waitMs: number; idle: boolean }> = []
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
    const adapter = values.live
      ? openaiText(model)
      : createOpenaiChat(model, 'scripted', {
          fetch: scriptedModel(page, task, modelMs),
        })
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
            },
            onAfterToolCall(_, info) {
              tools.push({ ms: info.duration, ok: info.ok })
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
      nonToolMs: totalMs - tools.reduce((sum, t) => sum + t.ms, 0),
      turns,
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
    captureMs: median(
      passed.map((s) => s.captures.reduce((sum, c) => sum + c.ms, 0)),
    ),
    toolMs: median(
      passed.map((s) => s.tools.reduce((sum, t) => sum + t.ms, 0)),
    ),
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
      { settings, screenshotDelay, wait, adaptive, summary: results, samples },
      null,
      2,
    ) + '\n',
  )
}
if (samples.some((s) => !s.ok)) process.exitCode = 1
