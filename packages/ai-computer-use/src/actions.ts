import { parseKeyCombo, toCombo, toKey } from './keys'
import type { ComputerDriver, MouseButton } from './types'

/** One Anthropic `scroll_amount` step, in pixels. */
export const SCROLL_STEP = 100

// ponytail: an OpenAI `wait` has no duration. 2 s is the wait in the OpenAI samples.
const OPENAI_WAIT_MS = 2000

// The Anthropic computer tool docs give these limits: `repeat` is 1 to 100, and a
// `hold_key` or `wait` duration is up to 300 seconds. Reject here, before any key goes down.
const MAX_KEY_REPEAT = 100
const MAX_WAIT_SECONDS = 300

type Point = { x: number; y: number }
type Input = Record<string, unknown>

export function isRecord(value: unknown): value is Input {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Waits `ms`. Rejects with the reason of `signal` when it aborts first. */
export function sleep(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal?.throwIfAborted()
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * The driver with `signal` on every action. Each action first throws when
 * the signal has aborted. `keyUp` and `mouseUp` run without the signal, so
 * an aborted action still releases what it held down. While a mouse button
 * is down, `move` also runs without the signal, so a drag that started always
 * ends at its last point. Without a signal, this returns `driver` as it is.
 */
export function withSignal(
  driver: ComputerDriver,
  signal: AbortSignal | undefined,
): ComputerDriver {
  if (!signal) return driver
  const options = { signal }
  const { zoom, cursorPosition, navigate } = driver
  let buttonDown = false
  return {
    display: driver.display,
    environment: driver.environment,
    screenshot: () => (signal.throwIfAborted(), driver.screenshot(options)),
    click: (x, y, click) => (
      signal.throwIfAborted(),
      driver.click(x, y, { ...click, signal })
    ),
    move: (x, y) =>
      buttonDown
        ? driver.move(x, y)
        : (signal.throwIfAborted(), driver.move(x, y, options)),
    mouseDown: (button) => (
      signal.throwIfAborted(),
      (buttonDown = true),
      driver.mouseDown(button, options)
    ),
    mouseUp: (button) => ((buttonDown = false), driver.mouseUp(button)),
    scroll: (x, y, deltaX, deltaY) => (
      signal.throwIfAborted(),
      driver.scroll(x, y, deltaX, deltaY, options)
    ),
    keyDown: (key) => (signal.throwIfAborted(), driver.keyDown(key, options)),
    keyUp: (key) => driver.keyUp(key),
    press: (keys) => (signal.throwIfAborted(), driver.press(keys, options)),
    type: (text) => (signal.throwIfAborted(), driver.type(text, options)),
    ...(zoom && {
      zoom: (region) => (
        signal.throwIfAborted(),
        zoom.call(driver, region, options)
      ),
    }),
    ...(cursorPosition && {
      cursorPosition: () => (
        signal.throwIfAborted(),
        cursorPosition.call(driver, options)
      ),
    }),
    ...(navigate && {
      navigate: (url) => (
        signal.throwIfAborted(),
        navigate.call(driver, url, options)
      ),
    }),
  }
}

export function invalid(key: string, expected: string) {
  return new Error(`Invalid computer action: "${key}" must be ${expected}.`)
}

export function readNumber(input: Input, key: string) {
  const value = input[key]
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw invalid(key, 'a number')
  }
  return value
}

/** The `keys` of an OpenAI `keypress`: a non-empty array of strings. */
export function readKeys(input: Input) {
  const keys = input['keys']
  const isValid =
    Array.isArray(keys) &&
    keys.length > 0 &&
    keys.every((key) => typeof key === 'string')
  if (!isValid) throw invalid('keys', 'a non-empty array of strings')
  return keys.filter((key) => typeof key === 'string')
}

export function readString(input: Input, key: string) {
  const value = input[key]
  if (typeof value !== 'string') throw invalid(key, 'a string')
  return value
}

function readOptionalString(input: Input, key: string) {
  const value = input[key]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw invalid(key, 'a string')
  return value
}

function readNumbers(input: Input, key: string, length: number) {
  const value = input[key]
  const isValid =
    Array.isArray(value) &&
    value.length === length &&
    value.every((item) => typeof item === 'number' && Number.isFinite(item))
  if (!isValid) throw invalid(key, `an array of ${length} numbers`)
  return value.filter((item) => typeof item === 'number')
}

function readCoordinate(input: Input, key: string) {
  const [x = 0, y = 0] = readNumbers(input, key, 2)
  return { x, y }
}

function readRepeat(input: Input) {
  if (input['repeat'] === undefined || input['repeat'] === null) return 1
  const repeat = readNumber(input, 'repeat')
  if (!Number.isInteger(repeat) || repeat < 1 || repeat > MAX_KEY_REPEAT) {
    throw invalid('repeat', `an integer from 1 to ${MAX_KEY_REPEAT}`)
  }
  return repeat
}

function readSeconds(input: Input, key: string) {
  const value = readNumber(input, key)
  if (value < 0 || value > MAX_WAIT_SECONDS) {
    throw invalid(key, `a number from 0 to ${MAX_WAIT_SECONDS}`)
  }
  return value
}

/**
 * Presses `keys` in order, runs `action`, then releases the keys that went
 * down. An abort of `signal` stops it between steps. The keys still go up.
 */
async function withKeys(
  driver: ComputerDriver,
  signal: AbortSignal | undefined,
  keys: Array<string>,
  action: () => Promise<void>,
) {
  const pressed: Array<string> = []
  let releaseError: unknown
  try {
    for (const key of keys) {
      await driver.keyDown(key)
      pressed.push(key)
      signal?.throwIfAborted()
    }
    await action()
  } finally {
    // One failed keyUp does not stop the rest.
    for (const key of pressed.reverse()) {
      await driver.keyUp(key).catch((error: unknown) => {
        releaseError ??= error
      })
    }
  }
  // Reached only when the action succeeded, so an action error wins.
  if (releaseError !== undefined) throw releaseError
}

/**
 * The point check of a guarded driver. It throws for a point that the
 * pointer must not go to.
 */
export const pointChecks = new WeakMap<
  ComputerDriver,
  (x: number, y: number) => void
>()

async function drag(
  driver: ComputerDriver,
  path: Array<Point>,
  signal: AbortSignal | undefined,
) {
  const [start, ...rest] = path
  if (start === undefined) throw invalid('path', 'a non-empty array')
  // Check the whole path first. A refused point after the button goes down
  // drops the item at the wrong place.
  const check = pointChecks.get(driver)
  for (const point of path) check?.(point.x, point.y)
  await driver.move(start.x, start.y)
  signal?.throwIfAborted()
  // After the button goes down, an abort does not stop the drag. Each
  // mouseUp is a drop, so a stop in the middle drops the item at the wrong
  // point.
  await driver.mouseDown('left')
  try {
    for (const point of rest) await driver.move(point.x, point.y)
  } finally {
    await driver.mouseUp('left')
  }
}

// ---------------------------------------------------------------------------
// Anthropic: `{ action: 'left_click', coordinate: [x, y], ... }`
// ---------------------------------------------------------------------------

const CLICKS = {
  left_click: { button: 'left', count: 1 },
  right_click: { button: 'right', count: 1 },
  middle_click: { button: 'middle', count: 1 },
  double_click: { button: 'left', count: 2 },
  triple_click: { button: 'left', count: 3 },
} as const

function isClick(action: string): action is keyof typeof CLICKS {
  return Object.prototype.hasOwnProperty.call(CLICKS, action)
}

/** The `coordinate` of the action, or the mouse position when it has none. */
async function anthropicPoint(driver: ComputerDriver, input: Input) {
  if (input['coordinate'] !== undefined && input['coordinate'] !== null) {
    return readCoordinate(input, 'coordinate')
  }
  if (!driver.cursorPosition) {
    throw new Error(
      'Invalid computer action: "coordinate" is missing, and the computer driver has no cursorPosition method.',
    )
  }
  return driver.cursorPosition()
}

function anthropicModifiers(input: Input) {
  const text = readOptionalString(input, 'text')
  return text ? parseKeyCombo(text) : []
}

function scrollDelta(direction: string, pixels: number) {
  switch (direction) {
    case 'up':
      return { deltaX: 0, deltaY: -pixels }
    case 'down':
      return { deltaX: 0, deltaY: pixels }
    case 'left':
      return { deltaX: -pixels, deltaY: 0 }
    case 'right':
      return { deltaX: pixels, deltaY: 0 }
    default:
      throw invalid('scroll_direction', '"up", "down", "left", or "right"')
  }
}

async function runAnthropicAction(
  driver: ComputerDriver,
  action: string,
  input: Input,
  signal: AbortSignal | undefined,
) {
  if (isClick(action)) {
    const click = CLICKS[action]
    const { x, y } = await anthropicPoint(driver, input)
    await withKeys(driver, signal, anthropicModifiers(input), () =>
      driver.click(x, y, click),
    )
    return undefined
  }

  switch (action) {
    case 'screenshot':
      return undefined
    case 'key': {
      const combos = readString(input, 'text').split(/\s+/).filter(Boolean)
      const repeat = readRepeat(input)
      for (let i = 0; i < repeat; i++) {
        for (const combo of combos) {
          signal?.throwIfAborted()
          await driver.press(parseKeyCombo(combo))
        }
      }
      return undefined
    }
    case 'type':
      await driver.type(readString(input, 'text'))
      return undefined
    case 'mouse_move': {
      const { x, y } = readCoordinate(input, 'coordinate')
      await driver.move(x, y)
      return undefined
    }
    case 'left_click_drag': {
      const path = [
        readCoordinate(input, 'start_coordinate'),
        readCoordinate(input, 'coordinate'),
      ]
      await withKeys(driver, signal, anthropicModifiers(input), () =>
        drag(driver, path, signal),
      )
      return undefined
    }
    case 'left_mouse_down': {
      // A drag checks its path first. This press has no coordinate, so use
      // the cursor. Without one, the button stays up.
      const check = pointChecks.get(driver)
      if (check) {
        if (!driver.cursorPosition) {
          throw new Error(
            'Refused: the screen changed and this driver has no cursorPosition method, so the mouse button stays up.',
          )
        }
        const { x, y } = await driver.cursorPosition()
        check(x, y)
      }
      await driver.mouseDown('left')
      return undefined
    }
    case 'left_mouse_up':
      await driver.mouseUp('left')
      return undefined
    case 'scroll': {
      const { x, y } = await anthropicPoint(driver, input)
      const pixels = readNumber(input, 'scroll_amount') * SCROLL_STEP
      const direction = readString(input, 'scroll_direction')
      const { deltaX, deltaY } = scrollDelta(direction, pixels)
      await withKeys(driver, signal, anthropicModifiers(input), () =>
        driver.scroll(x, y, deltaX, deltaY),
      )
      return undefined
    }
    case 'hold_key': {
      const keys = parseKeyCombo(readString(input, 'text'))
      const ms = readSeconds(input, 'duration') * 1000
      await withKeys(driver, signal, keys, () => sleep(ms, signal))
      return undefined
    }
    case 'wait':
      await sleep(readSeconds(input, 'duration') * 1000, signal)
      return undefined
    case 'cursor_position': {
      if (!driver.cursorPosition) {
        throw new Error(
          'The computer driver has no cursorPosition method, so the "cursor_position" action is not available.',
        )
      }
      const { x, y } = await driver.cursorPosition()
      return { type: 'text' as const, text: `X=${x},Y=${y}` }
    }
    case 'zoom': {
      if (!driver.zoom) {
        throw new Error(
          'The computer driver has no zoom method, so the "zoom" action is not available.',
        )
      }
      const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = readNumbers(input, 'region', 4)
      const bytes = await driver.zoom({
        x: x0,
        y: y0,
        width: x1 - x0,
        height: y1 - y0,
      })
      return { type: 'image' as const, bytes }
    }
    default:
      throw new Error(`Unknown computer action "${action}".`)
  }
}

// ---------------------------------------------------------------------------
// OpenAI: `{ action: { type: 'click', ... } }` or `{ actions: [...] }`
// ---------------------------------------------------------------------------

const OPENAI_BUTTONS: Record<string, MouseButton> = {
  left: 'left',
  right: 'right',
  wheel: 'middle',
  back: 'back',
  forward: 'forward',
}

function openaiModifiers(input: Input) {
  const keys = input['keys']
  if (keys === undefined || keys === null) return []
  const isValid =
    Array.isArray(keys) && keys.every((key) => typeof key === 'string')
  if (!isValid) throw invalid('keys', 'an array of strings')
  return keys.filter((key) => typeof key === 'string').map(toKey)
}

function readPath(input: Input) {
  const path = input['path']
  if (!Array.isArray(path)) throw invalid('path', 'an array of points')
  return path.map((point) => {
    if (!isRecord(point)) throw invalid('path', 'an array of points')
    return { x: readNumber(point, 'x'), y: readNumber(point, 'y') }
  })
}

async function runOpenAIAction(
  driver: ComputerDriver,
  input: unknown,
  signal: AbortSignal | undefined,
) {
  if (!isRecord(input)) throw invalid('action', 'an object')
  const type = readString(input, 'type')
  const modifiers = openaiModifiers(input)

  switch (type) {
    case 'screenshot':
      return
    case 'click': {
      const button = OPENAI_BUTTONS[readString(input, 'button')]
      if (!button) {
        throw invalid(
          'button',
          '"left", "right", "wheel", "back", or "forward"',
        )
      }
      const x = readNumber(input, 'x')
      const y = readNumber(input, 'y')
      await withKeys(driver, signal, modifiers, () =>
        driver.click(x, y, { button, count: 1 }),
      )
      return
    }
    case 'double_click': {
      const x = readNumber(input, 'x')
      const y = readNumber(input, 'y')
      await withKeys(driver, signal, modifiers, () =>
        driver.click(x, y, { button: 'left', count: 2 }),
      )
      return
    }
    case 'drag': {
      const path = readPath(input)
      await withKeys(driver, signal, modifiers, () =>
        drag(driver, path, signal),
      )
      return
    }
    case 'keypress':
      await driver.press(toCombo(readKeys(input)))
      return
    case 'move': {
      const x = readNumber(input, 'x')
      const y = readNumber(input, 'y')
      await withKeys(driver, signal, modifiers, () => driver.move(x, y))
      return
    }
    case 'scroll': {
      const x = readNumber(input, 'x')
      const y = readNumber(input, 'y')
      const deltaX = readNumber(input, 'scroll_x')
      const deltaY = readNumber(input, 'scroll_y')
      await withKeys(driver, signal, modifiers, () =>
        driver.scroll(x, y, deltaX, deltaY),
      )
      return
    }
    case 'type':
      await driver.type(readString(input, 'text'))
      return
    case 'wait':
      await sleep(OPENAI_WAIT_MS, signal)
      return
    default:
      throw new Error(`Unknown computer action "${type}".`)
  }
}

/** True for an `http:` or an `https:` URL. */
export function isWebUrl(url: string) {
  try {
    const { protocol } = new URL(url)
    return protocol === 'https:' || protocol === 'http:'
  } catch {
    return false
  }
}

// Gemini positions are on a 1000 by 1000 grid. Use the current driver's
// screenshot dimensions, even after switching from a browser to the desktop.
async function runGeminiAction(
  driver: ComputerDriver,
  action: Input,
  signal?: AbortSignal,
) {
  const name = readString(action, 'name')
  const args = action.args
  if (!isRecord(args)) throw invalid('args', 'an object')
  const pixel = (key: string, size: number) => {
    const n = readNumber(args, key)
    if (!Number.isInteger(n) || n < 0 || n > 999)
      throw invalid(key, 'an integer from 0 to 999')
    return Math.floor((n * size) / 1000)
  }
  const point = (prefix = '') => ({
    x: pixel(prefix + 'x', driver.display.width),
    y: pixel(prefix + 'y', driver.display.height),
  })
  switch (name) {
    case 'open_web_browser':
      // The browser driver already has a page. Return its first screenshot.
      if (driver.environment !== 'browser')
        throw invalid('environment', 'a browser')
      return
    case 'take_screenshot':
      return
    case 'click':
    case 'right_click':
    case 'middle_click':
    case 'double_click':
    case 'triple_click': {
      const { x, y } = point()
      return driver.click(x, y, CLICKS[name === 'click' ? 'left_click' : name])
    }
    case 'move':
    case 'mouse_down':
    case 'mouse_up': {
      const { x, y } = point()
      await driver.move(x, y)
      if (name === 'mouse_down') await driver.mouseDown('left')
      if (name === 'mouse_up') await driver.mouseUp('left')
      return
    }
    case 'drag_and_drop':
      return drag(driver, [point('start_'), point('end_')], signal)
    case 'scroll': {
      const { x, y } = point()
      const amount =
        'magnitude_in_pixels' in args
          ? readNumber(args, 'magnitude_in_pixels')
          : 300
      if (!Number.isInteger(amount) || amount < 0 || amount > 999)
        throw invalid('magnitude_in_pixels', 'an integer from 0 to 999')
      const { deltaX, deltaY } = scrollDelta(
        readString(args, 'direction'),
        amount,
      )
      return driver.scroll(x, y, deltaX, deltaY)
    }
    case 'type': {
      const text = readString(args, 'text')
      if (
        args.press_enter !== undefined &&
        typeof args.press_enter !== 'boolean'
      )
        throw invalid('press_enter', 'a boolean')
      if ('x' in args || 'y' in args) {
        const { x, y } = point()
        await driver.click(x, y, CLICKS.left_click)
      }
      await driver.type(text)
      if (args.press_enter) await driver.press(['Enter'])
      return
    }
    case 'press_key':
      return driver.press([toKey(readString(args, 'key'))])
    case 'key_down':
      return driver.keyDown(toKey(readString(args, 'key')))
    case 'key_up':
      return driver.keyUp(toKey(readString(args, 'key')))
    case 'hotkey':
      return driver.press(toCombo(readKeys(args)))
    case 'wait':
      return sleep(
        ('seconds' in args ? readSeconds(args, 'seconds') : 1) * 1000,
        signal,
      )
    case 'navigate': {
      const url = readString(args, 'url')
      if (
        driver.environment !== 'browser' ||
        !driver.navigate ||
        !isWebUrl(url)
      )
        throw invalid('url', 'an HTTP or HTTPS URL in a browser')
      return driver.navigate(url)
    }
    case 'go_back':
    case 'go_forward':
      if (driver.environment !== 'browser')
        throw invalid('environment', 'a browser')
      return driver.click(0, 0, {
        button: name === 'go_back' ? 'back' : 'forward',
        count: 1,
      })
    default:
      throw new Error(`Unknown Gemini computer action "${name}".`)
  }
}

/**
 * Runs one computer tool call from the model on a driver.
 *
 * The input shape picks the provider:
 * - A string `action` is an Anthropic action.
 * - An `action` with type `gemini` carries a named function and its arguments.
 * - Any other object `action` or an `actions` array is an OpenAI call. A batch runs
 *   in order.
 *
 * The result is `undefined` when the action has no output of its own. Then
 * the caller takes a screenshot. `zoom` gives `{ type: 'image', bytes }` and
 * `cursor_position` gives `{ type: 'text', text }`.
 *
 * Throws an `Error` for an input that is not valid, an unknown action, or a
 * `zoom` or `cursor_position` action when the driver has no such method.
 *
 * @param driver - The driver that controls the computer.
 * @param input - The raw tool input from the model.
 * @param signal - The abort signal of the tool call. It stops the waits.
 *   Wrap the driver with {@link withSignal} to give it to each action too.
 */
export async function runComputerAction(
  driver: ComputerDriver,
  input: unknown,
  signal?: AbortSignal,
) {
  if (!isRecord(input)) throw invalid('input', 'an object')
  // The call can abort while its machine starts.
  signal?.throwIfAborted()
  const { action, actions } = input
  if (typeof action === 'string') {
    return runAnthropicAction(driver, action, input, signal)
  }
  if (isRecord(action) && action.type === 'gemini') {
    await runGeminiAction(driver, action, signal)
    return undefined
  }
  if (Array.isArray(actions)) {
    for (const item of actions) {
      // An abort stops the batch before its next action.
      signal?.throwIfAborted()
      await runOpenAIAction(driver, item, signal)
    }
    return undefined
  }
  if (isRecord(action)) {
    await runOpenAIAction(driver, action, signal)
    return undefined
  }
  throw invalid('action', 'a string, an object, or an "actions" array')
}
