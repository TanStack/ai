import { setTimeout as sleep } from 'node:timers/promises'
import { OPENAI_ANSWER, openaiStream } from '../computer-stream'
import type { Page } from '@playwright/test'

const choose = 'Click Start. Wait for the green button, then click it.'
export const tasks = [
  {
    name: 'form',
    prompt: 'Enter TanStack in the name field and click Save.',
    delay: 0,
  },
  { name: 'reveal', prompt: choose, delay: 180 },
  { name: 'slow-choice', prompt: choose, delay: 700 },
] as const
export type Task = (typeof tasks)[number]

export async function loadTask(page: Page, task: Task, trial: number) {
  await page.setContent(`
    <style>
      body { margin: 40px; font: 18px system-ui; color: #132345 }
      button, input { position: absolute; top: 120px; left: 40px; width: 160px;
        height: 60px; box-sizing: border-box; font: inherit; border: 1px solid #64748b; border-radius: 8px }
      button { background: #e2e8f0 }
      .right { left: 240px }
      .target { background: #008040; color: white }
    </style>
    <p>${task.prompt}</p>
    <main></main>
  `)
  await page.evaluate(
    ({ name, delay, targetIndex }) => {
      const area = document.querySelector('main')!
      if (name === 'form') {
        area.innerHTML =
          '<input aria-label="Name" placeholder="Name"><button class="right">Save</button>'
        area.querySelector('button')!.onclick = () => {
          area.textContent =
            area.querySelector('input')!.value === 'TanStack'
              ? 'Done'
              : 'Wrong answer'
        }
        return
      }
      area.innerHTML = '<button>Start</button>'
      area.querySelector('button')!.onclick = () => {
        area.textContent = 'Loading...'
        setTimeout(() => {
          area.innerHTML =
            '<button>Left</button><button class="right">Right</button>'
          const ready = performance.now()
          area.querySelectorAll('button').forEach((button, index) => {
            const target = index === targetIndex
            if (target) button.classList.add('target')
            button.onclick = () => {
              area.dataset.reaction = String(performance.now() - ready)
              area.textContent = target ? 'Done' : 'Wrong answer'
            }
          })
        }, delay)
      }
    },
    { ...task, targetIndex: trial % 2 },
  )
}

function click(x: number) {
  return { type: 'click', button: 'left', x, y: 150 }
}

// Decode the last frame the model received. Reading the live DOM here would
// let a stale screenshot pass as soon as the page changed.
async function greenButton(page: Page, image: string) {
  return page.evaluate(async (src) => {
    const frame = new Image()
    frame.src = src
    await frame.decode()
    const canvas = document.createElement('canvas')
    canvas.width = frame.width
    canvas.height = frame.height
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(frame, 0, 0)
    for (const x of [120, 320]) {
      const [r, g, b] = ctx.getImageData(x, 130, 1, 1).data
      if (r < 20 && g > 100 && b < 90) return x
    }
    return null
  }, image)
}

type Action = Record<string, unknown>

// The reasoning double. It reads its step from the conversation, so it gives
// the baseline answers and also works after an action resolver took turns.
async function reason(page: Page, task: Task, items: Array<any>) {
  const done: Array<Action> = items.flatMap((item) =>
    item.type === 'computer_call' ? (item.actions ?? [item.action]) : [],
  )
  if (!done.length) return { type: 'screenshot' }
  const image = items.at(-1)?.output?.image_url
  if (typeof image !== 'string') throw new Error('Missing screenshot')
  if (task.name === 'form') {
    const form = [click(120), { type: 'type', text: 'TanStack' }, click(320)]
    return form[done.filter((a) => a.type !== 'screenshot').length]
  }
  const clicks = done.filter((a) => a.type === 'click').length
  if (clicks === 0) return click(120)
  if (clicks > 1) return undefined
  const x = await greenButton(page, image)
  return x === null ? { type: 'screenshot' } : click(x)
}

// A repeatable Responses endpoint. Each call asks for one action. `calls`
// gets the time of each reasoning call.
export function scriptedModel(
  page: Page,
  task: Task,
  modelMs: number,
  calls: Array<number> = [],
): typeof fetch {
  let turn = 0
  return async (input, init) => {
    const request = new Request(input, init)
    const { input: items } = await request.json()
    const id = String(++turn)
    const start = performance.now()
    if (modelMs) await sleep(modelMs, undefined, { signal: request.signal })
    const action = await reason(page, task, items)
    calls.push(performance.now() - start)
    const output = action
      ? {
          type: 'computer_call',
          id: 'cu_' + id,
          call_id: 'call_' + id,
          status: 'completed',
          actions: [action],
          pending_safety_checks: [],
        }
      : OPENAI_ANSWER
    return new Response(openaiStream('resp_' + id, [output])(), {
      headers: { 'Content-Type': 'text/event-stream' },
    })
  }
}
