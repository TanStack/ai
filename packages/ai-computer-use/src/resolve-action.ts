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

// Execute local actions at the exact requested pixel. Only the replay that
// Gemini sees needs normalized coordinates.
function geminiReplay(action: ResolvedAction, display: PointSize) {
  const point = ({ x, y }: Point) => {
    if (x < 0 || y < 0 || x >= display.width || y >= display.height)
      throw new Error('Gemini coordinates must lie inside the display.')
    return {
      x: Math.floor((x * 1000) / display.width),
      y: Math.floor((y * 1000) / display.height),
    }
  }
  switch (action.type) {
    case 'screenshot':
      return { name: 'take_screenshot', args: {} }
    case 'wait':
      return { name: 'wait', args: { seconds: 2 } }
    case 'click':
      return {
        name: action.button === 'right' ? 'right_click' : 'click',
        args: point(action),
      }
    case 'move':
    case 'double_click':
      return { name: action.type, args: point(action) }
    case 'type':
      return { name: 'type', args: { text: action.text } }
    case 'keypress':
      return { name: 'hotkey', args: { keys: action.keys } }
    case 'scroll': {
      const { scrollX: x, scrollY: y } = action
      const amount = Math.abs(x || y)
      if (!!x === !!y || !Number.isInteger(amount) || amount > 999)
        throw new Error('A Gemini scroll moves 1 to 999 pixels on one axis.')
      const direction = x ? (x > 0 ? 'right' : 'left') : y > 0 ? 'down' : 'up'
      return {
        name: 'scroll',
        args: { ...point(action), direction, magnitude_in_pixels: amount },
      }
    }
    case 'drag': {
      const [from, to, ...rest] = action.path
      if (!from || !to || rest.length)
        throw new Error('A Gemini drag needs exactly 2 points.')
      const start = point(from)
      const end = point(to)
      return {
        name: 'drag_and_drop',
        args: {
          start_x: start.x,
          start_y: start.y,
          end_x: end.x,
          end_y: end.y,
        },
      }
    }
  }
}

type PointSize = { width: number; height: number }

/**
 * Turns a resolved action into the computer tool call of the provider, and
 * checks it on the way. Throws for an action that is not valid, for an
 * action the provider cannot express, and for a provider other than
 * `openai`, `anthropic` or `gemini`.
 */
export function toProviderCall(
  provider: string,
  action: ResolvedAction,
  display?: PointSize,
) {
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
    case 'gemini':
      if (!display) throw new Error('Gemini needs the display size.')
      return {
        input: { actions: [openaiAction(record)] },
        metadata: {
          // A local resolver has no provider-issued thought signature.
          thoughtSignature: 'skip_thought_signature_validator',
          gemini: { computerAction: geminiReplay(action, display) },
        },
      }
    case 'anthropic':
      return { input: anthropicAction(record) }
    default:
      throw new Error(
        `actionResolver works with the openai, anthropic and gemini adapters. This chat uses "${provider}".`,
      )
  }
}
