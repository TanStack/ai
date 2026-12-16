import {
  SCROLL_STEP,
  invalid,
  isRecord,
  readKeys,
  readNumber,
  readString,
} from './actions'

import type { ModelMessage } from '@tanstack/ai'

type Point = { x: number; y: number }

/**
 * One computer action that an `actionResolver` returns. `createComputerUse`
 * sends it to the model in the format of the model's provider.
 */
export type ResolvedAction =
  | { type: 'screenshot' }
  | { type: 'wait' }
  | { type: 'click'; x: number; y: number; button?: 'left' | 'right' }
  | { type: 'double_click'; x: number; y: number }
  | { type: 'type'; text: string }
  | { type: 'keypress'; keys: ReadonlyArray<string> }
  | { type: 'scroll'; x: number; y: number; scrollX: number; scrollY: number }
  | { type: 'move'; x: number; y: number }
  | { type: 'drag'; path: ReadonlyArray<Point> }

/**
 * Answers a computer-use turn with your own code, before the model is called.
 * Return one action to run it, or `undefined` to let the model take the turn.
 *
 * - `frame`: the PNG of the latest screenshot in the conversation.
 *   `undefined` on the first turn.
 * - `messages`: the conversation so far. Read only.
 * - `screenshot()`: takes a fresh screenshot. Check the page again with it
 *   before you return a click.
 * - `threadId` and `signal`: the thread and the abort signal of the run.
 *
 * A resolver that throws fails the run.
 */
export type ActionResolver = (input: {
  frame: Uint8Array | undefined
  messages: ReadonlyArray<ModelMessage>
  screenshot: () => Promise<Uint8Array>
  threadId: string
  signal: AbortSignal
}) => ResolvedAction | undefined | Promise<ResolvedAction | undefined>

/** One Anthropic `wait`, in seconds. Same as an OpenAI `wait`. */
const ANTHROPIC_WAIT_SECONDS = 2

function readPoint(value: unknown) {
  if (!isRecord(value)) throw invalid('path', 'an array of { x, y } points')
  return { x: readNumber(value, 'x'), y: readNumber(value, 'y') }
}

function readPath(action: Record<string, unknown>) {
  const path = action['path']
  if (!Array.isArray(path) || path.length < 2) {
    throw invalid('path', 'an array of 2 or more points')
  }
  return path.map(readPoint)
}

function readButton(action: Record<string, unknown>) {
  const button = action['button'] ?? 'left'
  if (button !== 'left' && button !== 'right') {
    throw invalid('button', '"left" or "right"')
  }
  return button
}

/** The action in the input format of the OpenAI computer tool. */
function openaiAction(action: Record<string, unknown>) {
  const type = readString(action, 'type')
  const point = () => ({
    x: readNumber(action, 'x'),
    y: readNumber(action, 'y'),
  })
  switch (type) {
    case 'screenshot':
    case 'wait':
      return { type }
    case 'click':
      return { type, button: readButton(action), ...point() }
    case 'double_click':
    case 'move':
      return { type, ...point() }
    case 'type':
      return { type, text: readString(action, 'text') }
    case 'keypress':
      return { type, keys: readKeys(action) }
    case 'scroll':
      return {
        type,
        ...point(),
        scroll_x: readNumber(action, 'scrollX'),
        scroll_y: readNumber(action, 'scrollY'),
      }
    case 'drag':
      return { type, path: readPath(action) }
    default:
      throw new Error(`Unknown resolved action "${type}".`)
  }
}

function scrollOf(action: Record<string, unknown>) {
  const scrollX = readNumber(action, 'scrollX')
  const scrollY = readNumber(action, 'scrollY')
  const isOneAxis = (scrollX === 0) !== (scrollY === 0)
  if (!isOneAxis) {
    throw new Error(
      'Invalid resolved action: an Anthropic scroll moves on one axis. Set exactly one of scrollX and scrollY to a number other than 0.',
    )
  }
  const delta = scrollX || scrollY
  const direction =
    scrollY > 0 ? 'down' : scrollY < 0 ? 'up' : scrollX > 0 ? 'right' : 'left'
  return {
    scroll_direction: direction,
    scroll_amount: Math.max(1, Math.round(Math.abs(delta) / SCROLL_STEP)),
  }
}

/** The action in the input format of the Anthropic computer tool. */
function anthropicAction(action: Record<string, unknown>) {
  const type = readString(action, 'type')
  const coordinate = () => [readNumber(action, 'x'), readNumber(action, 'y')]
  switch (type) {
    case 'screenshot':
      return { action: type }
    case 'wait':
      return { action: type, duration: ANTHROPIC_WAIT_SECONDS }
    case 'click': {
      const button = readButton(action)
      return {
        action: button === 'right' ? 'right_click' : 'left_click',
        coordinate: coordinate(),
      }
    }
    case 'double_click':
      return { action: type, coordinate: coordinate() }
    case 'move':
      return { action: 'mouse_move', coordinate: coordinate() }
    case 'type':
      return { action: type, text: readString(action, 'text') }
    case 'keypress':
      return {
        action: 'key',
        text: readKeys(action)
          .map((key) => (key === ' ' ? 'space' : key === '+' ? 'plus' : key))
          .join('+'),
      }
    case 'scroll':
      return { action: type, coordinate: coordinate(), ...scrollOf(action) }
    case 'drag': {
      const [from, to, ...rest] = readPath(action)
      if (!from || !to || rest.length > 0) {
        throw new Error(
          'Invalid resolved action: an Anthropic drag goes from one point to one other point. Give a path of exactly 2 points.',
        )
      }
      return {
        action: 'left_click_drag',
        start_coordinate: [from.x, from.y],
        coordinate: [to.x, to.y],
      }
    }
    default:
      throw new Error(`Unknown resolved action "${type}".`)
  }
}

/**
 * Turns a resolved action into the computer tool call of the provider, and
 * checks it on the way. Throws for an action that is not valid, for an
 * action the provider cannot express, and for a provider other than
 * `openai` or `anthropic`.
 */
export function toProviderCall(provider: string, action: ResolvedAction) {
  const record: Record<string, unknown> = { ...action }
  switch (provider) {
    case 'openai':
      return {
        input: { actions: [openaiAction(record)], pending_safety_checks: [] },
        // The OpenAI adapter sends a call with this metadata back as a
        // `computer_call` item. OpenAI wants an item id that starts with `cu`.
        metadata: {
          openaiUserTool: 'computer',
          // Not crypto.randomUUID: Node 18 has no global `crypto` in ESM.
          itemId: `cu_${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`,
        },
      }
    case 'anthropic':
      return { input: anthropicAction(record) }
    default:
      throw new Error(
        `actionResolver works with the openai and anthropic adapters. This chat uses "${provider}".`,
      )
  }
}
