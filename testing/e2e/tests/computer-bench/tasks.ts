import { setTimeout as sleep } from 'node:timers/promises'
import {
  ANTHROPIC_START,
  OPENAI_ANSWER,
  anthropicEnd,
  anthropicStream,
  eventStream,
  openaiEvents,
  toolsetCall,
} from '../computer-stream.ts'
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
  // Worst cases. The first click changes nothing on screen.
  {
    name: 'no-change',
    prompt: 'Click the Note label, then click Save.',
    delay: 0,
  },
  // A spinner keeps moving, so no two frames are the same.
  { name: 'animated', prompt: choose, delay: 180 },
] as const
export const controlTasks = [
  {
    name: 'button',
    prompt: 'Click the "Export CSV" button.',
    delay: 0,
    label: 'Export CSV',
    other: 'Export JSON',
  },
  {
    name: 'link',
    prompt: 'Click the "Release notes" link.',
    delay: 0,
    label: 'Release notes',
    other: 'All versions',
  },
  {
    name: 'checkbox',
    prompt: 'Click the "Quiet hours" checkbox.',
    delay: 0,
    label: 'Quiet hours',
    other: 'Daily digest',
  },
] as const
export type Task = (typeof tasks)[number] | (typeof controlTasks)[number]

// Only the fixture and scripted baseline know this layout. Live models
// and resolvers get the prompt and the page, never these coordinates.
function position(trial: number) {
  return { x: trial % 2 ? 540 : 185, y: 115 + ((trial * 97) % 270) }
}

export async function loadTask(page: Page, task: Task, trial: number) {
  if ('label' in task) {
    const { x, y } = position(trial)
    const tag = (label: string, left: number) => {
      const style = `position:absolute;left:${left - 105}px;top:${y - 26}px;width:210px;height:52px;display:flex;align-items:center;justify-content:center;gap:8px;box-sizing:border-box`
      if (task.name === 'button')
        return `<button style="${style}">${label}</button>`
      if (task.name === 'link')
        return `<a href="#" style="${style}">${label}</a>`
      return `<label style="${style}"><input type="checkbox">${label}</label>`
    }
    await page.setContent(`
      <style>body,button {font: 19px system-ui} button {background:${trial % 2 ? '#ffe2ab' : '#c2abff'};border:0;border-radius:14px} input {width:23px;height:23px}</style>
      <p>${task.prompt}</p><main>${tag(task.label, x)}${tag(task.other, 725 - x)}</main>
    `)
    await page.evaluate(() => {
      const area = document.querySelector('main')!
      const ready = performance.now()
      area.querySelectorAll('button,a,input').forEach((control, index) => {
        control.addEventListener('click', (event) => {
          event.preventDefault()
          area.dataset.reaction = String(performance.now() - ready)
          area.textContent = index === 0 ? 'Done' : 'Wrong answer'
        })
      })
    })
    return
  }
  await page.setContent(`
    <style>
      body { margin: 40px; font: 18px system-ui; color: #132345 }
      button, input, .note { position: absolute; top: 120px; left: 40px; width: 160px;
        height: 60px; box-sizing: border-box; font: inherit; border: 1px solid #64748b; border-radius: 8px }
      button { background: #e2e8f0 }
      .right { left: 240px }
      .target { background: #008040; color: white }
      .note { border: none; padding: 16px }
      .spin { position: absolute; top: 20px; left: 720px; width: 24px; height: 24px;
        border: 4px solid #64748b; border-top-color: transparent; border-radius: 50%;
        animation: spin 1s linear infinite }
      @keyframes spin { to { transform: rotate(360deg) } }
    </style>
    <p>${task.prompt}</p>
    ${task.name === 'animated' ? '<div class="spin"></div>' : ''}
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
      if (name === 'no-change') {
        area.innerHTML =
          '<span class="note">Note</span><button class="right">Save</button>'
        let noted = false
        area.querySelector<HTMLElement>('.note')!.onclick = () => {
          noted = true
        }
        area.querySelector('button')!.onclick = () => {
          if (!noted) return
          area.textContent = 'Done'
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

/**
 * How the scripted model sends its actions:
 * - `single`: OpenAI, one action per turn.
 * - `actions`: OpenAI, the predictable actions of a turn in one `actions` array.
 * - `calls`: the Anthropic computer toolset, the predictable actions of a turn
 *   as separate tool calls.
 */
export const plans = ['single', 'actions', 'calls'] as const
export type Plan = (typeof plans)[number]

type Action =
  | { type: 'screenshot' }
  | { type: 'click'; button: 'left'; x: number; y: number }
  | { type: 'type'; text: string }

function click(x: number) {
  return { type: 'click', button: 'left', x, y: 150 } as const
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

/**
 * The next actions of the script, or `undefined` for the final answer.
 * With `batch`, a turn groups the actions whose result the script can predict
 * from the last frame. An action with a result it cannot predict ends the
 * turn, so the next turn sees a new screenshot: a checkpoint. These are
 * scripted predictions. A live model picks its own batches.
 */
function script(page: Page, task: Task, batch: boolean, trial: number) {
  // The form does not change until Save, so its three actions are predictable.
  const form: Array<Action> = [
    click(120),
    { type: 'type', text: 'TanStack' },
    click(320),
  ]
  // The Note click changes nothing, so both clicks are predictable.
  const noChange: Array<Action> = [click(120), click(320)]
  const shot: Array<Action> = [{ type: 'screenshot' }]
  // It reads its step from the actions in the conversation, so it also works
  // after an action resolver took some turns.
  return async (done: Array<string>, image: string | undefined) => {
    if (!done.length) return shot
    if (image === undefined) throw new Error('Missing screenshot')
    if ('label' in task) {
      if (done.includes('click')) return undefined
      const { x, y } = position(trial)
      return [{ ...click(x), y }]
    }
    if (task.name === 'form') {
      const left = form.slice(done.filter((a) => a !== 'screenshot').length)
      const actions = batch ? left : left.slice(0, 1)
      return actions.length ? actions : undefined
    }
    if (task.name === 'no-change') {
      const actions = batch ? noChange.splice(0) : noChange.splice(0, 1)
      return actions.length ? actions : undefined
    }
    // Checkpoint: Start shows the buttons after a delay that the script
    // does not know, and the green side changes between trials.
    const clicks = done.filter((a) => a === 'click').length
    if (clicks === 0) return [click(120)]
    if (clicks > 1) return undefined
    const x = await greenButton(page, image)
    if (x === null) return shot
    return [click(x)]
  }
}

/** The kind of each action in an OpenAI or Anthropic request, in order. */
function doneActions(body: {
  input?: Array<{ type?: string; actions?: Array<{ type: string }> }>
  messages?: Array<{ content: string | Array<AnthropicBlock> }>
}) {
  if (body.input) {
    return body.input.flatMap((item) =>
      item.type === 'computer_call'
        ? (item.actions ?? []).map((action) => action.type)
        : [],
    )
  }
  return (body.messages ?? []).flatMap((message) =>
    typeof message.content === 'string'
      ? []
      : message.content
          .filter((block) => block.type === 'tool_use')
          .map((block) =>
            block.name === 'left_click' ? 'click' : (block.name ?? ''),
          ),
  )
}

interface AnthropicBlock {
  type: string
  name?: string
  content?: string | Array<AnthropicBlock>
  source?: { type: string; media_type: string; data: string }
}

/** The last image in the messages of an Anthropic request, as a data URL. */
function lastAnthropicImage(
  messages: Array<{ content: string | Array<AnthropicBlock> }>,
) {
  const blocks = messages.flatMap((message) =>
    typeof message.content === 'string' ? [] : message.content,
  )
  // A screenshot sits inside the tool_result of its call.
  const parts = blocks.flatMap((block) =>
    Array.isArray(block.content) ? block.content : [block],
  )
  const source = parts
    .filter((part) => part.source?.type === 'base64')
    .at(-1)?.source
  return source ? `data:${source.media_type};base64,${source.data}` : undefined
}

/** One Anthropic computer toolset call for a scripted action. */
function anthropicCall(action: Action, index: number, id: string) {
  switch (action.type) {
    case 'screenshot':
      return toolsetCall(index, id, 'screenshot', {})
    case 'click':
      return toolsetCall(index, id, 'left_click', {
        coordinate: [action.x, action.y],
      })
    case 'type':
      return toolsetCall(index, id, 'type', { text: action.text })
  }
}

/**
 * A repeatable model endpoint: OpenAI Responses for `single` and `actions`,
 * Anthropic Messages for `calls`.
 */
export function scriptedModel(
  page: Page,
  task: Task,
  modelMs: number,
  plan: Plan,
  trial = 0,
): typeof fetch {
  let turn = 0
  const next = script(page, task, plan !== 'single', trial)
  const respond = scriptedTurns(page, task, modelMs, plan, trial)
  return async (input, init) => {
    const request = new Request(input, init)
    const body = await request.json()
    if (plan === 'calls') {
      const id = String(++turn)
      if (modelMs) await sleep(modelMs, undefined, { signal: request.signal })
      const done = doneActions(body)
      const actions = await next(done, lastAnthropicImage(body.messages))
      const calls = (actions ?? []).flatMap((action, index) =>
        anthropicCall(action, index, `toolu_${id}_${index}`),
      )
      const stream = anthropicStream([
        ANTHROPIC_START,
        ...calls,
        ...anthropicEnd(actions ? 'tool_use' : 'end_turn'),
      ])
      return new Response(stream(), {
        headers: { 'Content-Type': 'text/event-stream' },
      })
    }
    const events = await respond(body.input, request.signal)
    return new Response(eventStream(events), {
      headers: { 'Content-Type': 'text/event-stream' },
    })
  }
}

export function scriptedTurns(
  page: Page,
  task: Task,
  modelMs: number,
  plan: Plan = 'single',
  trial = 0,
) {
  let turn = 0
  const next = script(page, task, plan !== 'single', trial)
  return async (
    input: Array<{
      type?: string
      actions?: Array<{ type: string }>
      output?: { image_url?: string }
    }>,
    signal: AbortSignal,
  ) => {
    const id = String(++turn)
    if (modelMs) await sleep(modelMs, undefined, { signal })
    const done = doneActions({ input })
    const actions = await next(done, input.at(-1)?.output?.image_url)
    const output = actions
      ? {
          type: 'computer_call',
          id: 'cu_' + id,
          call_id: 'call_' + id,
          status: 'completed',
          actions,
          pending_safety_checks: [],
        }
      : OPENAI_ANSWER
    return openaiEvents('resp_' + id, [output])
  }
}
