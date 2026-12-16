import { setTimeout as sleep } from 'node:timers/promises'
import {
  ANTHROPIC_START,
  OPENAI_ANSWER,
  anthropicEnd,
  anthropicStream,
  openaiStream,
  toolsetCall,
} from '../computer-stream'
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

interface AnthropicBlock {
  type: string
  name?: string
  input?: { coordinate?: [number, number]; text?: string }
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

/** The computer actions already in an Anthropic conversation. */
function anthropicDone(
  messages: Array<{ content: string | Array<AnthropicBlock> }>,
) {
  const blocks = messages.flatMap((message) =>
    typeof message.content === 'string' ? [] : message.content,
  )
  const done: Array<Action> = []
  for (const block of blocks) {
    if (block.type !== 'tool_use') continue
    if (block.name === 'screenshot') done.push({ type: 'screenshot' })
    else if (block.name === 'left_click' && block.input?.coordinate) {
      const [x, y] = block.input.coordinate
      done.push({ type: 'click', button: 'left', x, y })
    } else if (block.name === 'type' && typeof block.input?.text === 'string') {
      done.push({ type: 'type', text: block.input.text })
    }
  }
  return done
}

/** The computer actions and latest screenshot in an OpenAI Responses input. */
function openaiHistory(items: Array<any>) {
  const done: Array<Action> = items.flatMap((item) =>
    item.type === 'computer_call' ? (item.actions ?? [item.action]) : [],
  )
  const image = items.at(-1)?.output?.image_url
  return {
    done,
    image: typeof image === 'string' ? image : undefined,
  }
}

/**
 * The next actions of the script, or `undefined` for the final answer.
 * It reads its step from the conversation, so it gives the baseline answers
 * and also works after an action resolver took turns.
 * With `batch`, a turn groups the actions whose result the script can predict
 * from the last frame. An action with a result it cannot predict ends the
 * turn, so the next turn sees a new screenshot: a checkpoint. These are
 * scripted predictions. A live model picks its own batches.
 */
async function nextActions(
  page: Page,
  task: Task,
  done: Array<Action>,
  image: string | undefined,
  batch: boolean,
): Promise<Array<Action> | undefined> {
  const shot: Array<Action> = [{ type: 'screenshot' }]
  if (!done.length) return shot
  if (image === undefined) throw new Error('Missing screenshot')
  if (task.name === 'form') {
    const form: Array<Action> = [
      click(120),
      { type: 'type', text: 'TanStack' },
      click(320),
    ]
    const remaining = form.slice(
      done.filter((action) => action.type !== 'screenshot').length,
    )
    if (!remaining.length) return undefined
    return batch ? remaining : remaining.slice(0, 1)
  }
  const clicks = done.filter((action) => action.type === 'click').length
  if (clicks === 0) return [click(120)]
  if (clicks > 1) return undefined
  const x = await greenButton(page, image)
  return x === null ? shot : [click(x)]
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
 * Anthropic Messages for `calls`. `calls` gets the time of each reasoning
 * call.
 */
export function scriptedModel(
  page: Page,
  task: Task,
  modelMs: number,
  plan: Plan,
  calls: Array<number> = [],
): typeof fetch {
  let turn = 0
  return async (input, init) => {
    const request = new Request(input, init)
    const body = await request.json()
    const id = String(++turn)
    const start = performance.now()
    if (modelMs) await sleep(modelMs, undefined, { signal: request.signal })
    const history =
      plan === 'calls'
        ? {
            done: anthropicDone(body.messages),
            image: lastAnthropicImage(body.messages),
          }
        : openaiHistory(body.input)
    const actions = await nextActions(
      page,
      task,
      history.done,
      history.image,
      plan !== 'single',
    )
    calls.push(performance.now() - start)
    if (plan === 'calls') {
      const toolCalls = (actions ?? []).flatMap((action, index) =>
        anthropicCall(action, index, `toolu_${id}_${index}`),
      )
      const stream = anthropicStream([
        ANTHROPIC_START,
        ...toolCalls,
        ...anthropicEnd(actions ? 'tool_use' : 'end_turn'),
      ])
      return new Response(stream(), {
        headers: { 'Content-Type': 'text/event-stream' },
      })
    }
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
    return new Response(openaiStream('resp_' + id, [output])(), {
      headers: { 'Content-Type': 'text/event-stream' },
    })
  }
}
