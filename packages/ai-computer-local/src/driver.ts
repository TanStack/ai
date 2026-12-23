import { createRequire } from 'node:module'
import { release } from 'node:os'
import {
  captureMacScreen,
  macFrames,
  listMacApplications,
  macFocusOnDisplay,
  macControls,
} from './mac-control'
import { liveControls, stableFrame } from './live-controls'
import { toPng } from './png'
import {
  listWindowsApplications,
  windowsControls,
  windowsFocusOnDisplay,
  windowsScreenSize,
  windowsTaskbar,
} from './windows-control'
import type { MacApplication } from './mac-control'
import type { WindowsApplication } from './windows-control'
import type {
  ComputerDriver,
  ComputerDriverFactory,
  ControlSession,
  MouseButton,
  ScreenRegion,
} from '@tanstack/ai-computer-use'
import type { Bitmap } from './png'

/** The parts of `@jitsi/robotjs` that the driver uses. */
export interface RobotLike {
  getScreenSize: () => { width: number; height: number }
  getMousePos: () => { x: number; y: number }
  moveMouse: (x: number, y: number) => void
  mouseClick: (button?: string, double?: boolean) => void
  mouseToggle: (down?: string, button?: string) => void
  scrollMouse: (x: number, y: number) => void
  keyToggle: (key: string, down: string) => void
  keyTap?: (key: string, modifiers: Array<string>) => void
  typeString: (text: string) => void
  screen: {
    capture: (x?: number, y?: number, width?: number, height?: number) => Bitmap
  }
}

type Target<App, Options> =
  | ControlSession
  | Options
  | ((apps: ReadonlyArray<App>) => Options | undefined)

/** Pass sessions, native options or a selector called on the first observation. */
export interface PlatformControls {
  mac?: Target<MacApplication, Parameters<typeof macControls>[0]>
  windows?: Target<WindowsApplication, Parameters<typeof windowsControls>[0]>
}

/** Options for {@link localComputer}. */
export interface LocalComputerOptions {
  /**
   * Read the buttons, fields and text of the foreground Mac or Windows
   * window, so a planner can act without a screenshot. On by default.
   * `{ readText: false }` skips static text. `false` turns it off. Explicit
   * controls take precedence.
   */
  accessibility?: boolean | { readText?: boolean }
  /**
   * Keep controls and Mac frames warm while the model works. On by default.
   * Control checks stop after 60 seconds without a control read or a
   * screenshot. The macOS screen stream stops after 10 seconds without a
   * screenshot. Both start again on the next one. `close()` stops them at once.
   */
  realtime?: boolean
  /** Authorize a full native menu path before invoking it. */
  allowMenu?: (path: ReadonlyArray<string>) => boolean
  /** Optional isolated browser for tasks with target: 'browser'. */
  browser?: ComputerDriverFactory
  /** A session or per-platform targets. Close driver.controls after use. */
  controls?: ControlSession | PlatformControls
  /**
   * The size of the screenshots that the model sees. The driver scales each
   * screenshot down to this size, and scales each point from the model up to
   * the screen. The default is the screen size, scaled down to fit in
   * 1280 x 800.
   */
  display?: { width: number; height: number }
  /** The robot that moves the mouse and presses the keys. The default is `@jitsi/robotjs`. */
  robot?: RobotLike
}

/** The height of the macOS menu bar in points, with a margin. */
const MENU_BAR_POINTS = 40

/** Stop the control checks after this long without a read or a screenshot. */
const CONTROLS_IDLE_MS = 60_000
/** Stop the macOS screen stream after this long without a screenshot. */
const FRAMES_IDLE_MS = 10_000

/** Run `stop` once `touch` has not been called for `ms`. */
function idleStop(ms: number, stop: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined
  return {
    touch() {
      clearTimeout(timer)
      timer = setTimeout(stop, ms)
      timer.unref?.()
    },
    stop() {
      clearTimeout(timer)
      stop()
    },
  }
}

/** The largest default display. Bigger screenshots cost more tokens, and the providers scale them down anyway. */
const MAX_DISPLAY = { width: 1280, height: 800 }

/** `KeyboardEvent.key` names that differ from the robotjs names. Other names are lowercased. */
const ROBOT_KEYS: Record<string, string> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  Meta: 'command',
  ContextMenu: 'menu',
  ' ': 'space',
}

/** The character of Shift and each US number-row or symbol key. */
const US_SHIFTED: Record<string, string | undefined> = Object.fromEntries(
  [..."1234567890-=[]\\;',./`"].map((key, i) => [
    key,
    '!@#$%^&*()_+{}|:"<>?~'[i],
  ]),
)

function toRobotKey(key: string) {
  return ROBOT_KEYS[key] ?? (key.length === 1 ? key : key.toLowerCase())
}

function toRobotButton(button: MouseButton) {
  if (button === 'back' || button === 'forward') {
    throw new Error(`The local computer has no "${button}" mouse button.`)
  }
  return button
}

function currentEnvironment() {
  if (process.platform === 'win32') return 'windows'
  if (process.platform === 'darwin') return 'mac'
  return 'linux'
}

function nativeControls<App, Options extends object>(
  target: Target<App, Options> | undefined,
  list: (signal?: AbortSignal) => Promise<Array<App>>,
  open: (options: Options) => ControlSession,
): ControlSession | undefined {
  if (!target || 'observe' in target) return target
  if (typeof target !== 'function') return open(target)
  return lazyControls(target, list, open)
}

function lazyControls<App, Options extends object>(
  target: (apps: ReadonlyArray<App>) => Options | undefined,
  list: (signal?: AbortSignal) => Promise<Array<App>>,
  open: (options: Options) => ControlSession,
): ControlSession {
  let session: ControlSession | undefined
  let started = false
  let closed = false
  return {
    async observe(signal) {
      signal?.throwIfAborted()
      if (closed) return
      // Reserve selection before awaiting the list so concurrent reads cannot rebind.
      if (!started) {
        started = true
        let apps: Array<App>
        try {
          apps = await list(signal)
          signal?.throwIfAborted()
        } catch (error) {
          started = false
          throw error
        }
        if (closed) return
        // Once the selector runs, even a missing match is final.
        const selected = target(apps)
        if (selected) session = open(selected)
      }
      return session?.observe(signal)
    },
    async switchTo(destination, signal, observation) {
      signal?.throwIfAborted()
      if (!session?.switchTo || closed) return false
      return session.switchTo(destination, signal, observation)
    },
    async selectMenu(path, signal, observation) {
      signal?.throwIfAborted()
      if (!session?.selectMenu || closed) return false
      return session.selectMenu(path, signal, observation)
    },
    async perform(step, signal, observation) {
      signal?.throwIfAborted()
      if (!session || closed) return false
      return session.perform(step, signal, observation)
    },
    close() {
      closed = true
      session?.close()
    },
  }
}

function selectControls(controls: LocalComputerOptions['controls']) {
  if (!controls || 'observe' in controls) return controls
  if (process.platform === 'darwin') {
    return nativeControls(controls.mac, listMacApplications, macControls)
  }
  if (process.platform === 'win32') {
    return nativeControls(
      controls.windows,
      listWindowsApplications,
      windowsControls,
    )
  }
  return undefined
}

function foreground<T extends { frontmost: boolean }>(apps: ReadonlyArray<T>) {
  const active = apps.filter((app) => app.frontmost)
  return active.length === 1 ? active[0] : undefined
}

// A missing helper (for example, no Swift compiler) means no controls. The
// task then uses screenshots instead of failing.
function optional<App>(list: (signal?: AbortSignal) => Promise<Array<App>>) {
  return (signal?: AbortSignal): Promise<Array<App>> =>
    list(signal).catch((error: unknown) => {
      if (signal?.aborted) throw error
      return []
    })
}

function automaticControls({
  accessibility = true,
  controls,
}: LocalComputerOptions) {
  if (accessibility === false || controls) return
  const readText = accessibility === true || accessibility.readText !== false
  if (process.platform === 'darwin') {
    return () =>
      lazyControls(
        (apps) => {
          const app = foreground(apps)
          return app && { pid: app.pid, readText }
        },
        optional<MacApplication>(listMacApplications),
        macControls,
      )
  }
  if (process.platform === 'win32') {
    return () =>
      lazyControls(
        (apps) => {
          const app = foreground(apps)
          return app && { pid: app.pid, hwnd: app.hwnd, readText }
        },
        // The driver captures only the main display. A foreground window on
        // another monitor gets no controls, so the planner uses the screen.
        optional<WindowsApplication>(async (signal) =>
          (await windowsFocusOnDisplay(signal)) === false
            ? []
            : listWindowsApplications(signal),
        ),
        windowsControls,
      )
  }
  return undefined
}

/** Refuse text input that would go to a window the model cannot see. */
async function checkFocus(signal?: AbortSignal) {
  const focusOnDisplay =
    process.platform === 'win32'
      ? windowsFocusOnDisplay
      : process.platform === 'darwin'
        ? macFocusOnDisplay
        : undefined
  // The helper cannot start or cannot tell: type as before.
  const onDisplay = await focusOnDisplay?.(signal).catch(() => {
    signal?.throwIfAborted()
    return undefined
  })
  if (onDisplay === false)
    throw new Error(
      'The focused window is on another monitor. Click the target window first.',
    )
}

/** robotjs scrolls in pixels on macOS, in wheel clicks on Linux, and in 120 units for each wheel notch on Windows. */
function scrollUnits(pixels: number) {
  if (pixels === 0 || process.platform === 'darwin') return pixels
  // ponytail: one wheel notch is about 100 px.
  const notches = pixels / 100
  if (process.platform === 'win32') return Math.round(notches * 120)
  return Math.sign(pixels) * Math.max(1, Math.round(Math.abs(notches)))
}

function fitDisplay(screen: { width: number; height: number }) {
  const scale = Math.min(
    1,
    MAX_DISPLAY.width / screen.width,
    MAX_DISPLAY.height / screen.height,
  )
  return {
    width: Math.round(screen.width * scale),
    height: Math.round(screen.height * scale),
  }
}

/** Load robotjs on the first call, so an import of this package does not load the native addon. */
function loadRobot() {
  return createRequire(import.meta.url)('@jitsi/robotjs')
}

/**
 * Create a `ComputerDriver` for the machine that runs this code. The model
 * controls the real mouse, keyboard, and main screen.
 *
 * All threads share this one machine. `createComputerUse` never closes it.
 *
 * CAUTION: the model can do on this machine what you can do. Use a VM or
 * `sandboxComputer` from `@tanstack/ai-computer-sandbox` when you cannot watch it.
 *
 * Needs `@jitsi/robotjs`. On macOS, give the app that runs Node the
 * Accessibility and Screen Recording permissions. On Linux, it needs X11.
 *
 * @example
 * const computerUse = createComputerUse({ driver: localComputer() })
 */
export function localComputer(options: LocalComputerOptions = {}) {
  const robot: RobotLike = options.robot ?? loadRobot()
  // The accessibility driver already requires the Swift helper.
  const useScreenCaptureKit =
    process.platform === 'darwin' &&
    options.accessibility !== false &&
    !options.robot &&
    Number.parseInt(release(), 10) >= 23
  const screen = robot.getScreenSize()
  const display = options.display ?? fitDisplay(screen)
  const controls = selectControls(options.controls)
  const automatic = automaticControls(options)
  const realtime = options.realtime !== false
  const live = realtime && automatic ? liveControls(automatic) : undefined
  const frames =
    realtime && useScreenCaptureKit
      ? macFrames(display.width, display.height)
      : undefined
  // Control checks are cheap, so they stay ready between commands. An idle
  // stream keeps the macOS recording indicator on, so it stops sooner.
  const warmControls = live && idleStop(CONTROLS_IDLE_MS, live.close)
  const warmFrames = frames && idleStop(FRAMES_IDLE_MS, frames.close)
  const startControls = () => {
    warmControls?.touch()
    live?.start()
  }
  const openControls = live
    ? () => {
        startControls()
        return live.open()
      }
    : automatic
  const allowMenu = options.allowMenu
  // Clocks and status icons change on their own. A notched MacBook has the
  // tallest menu bar, at 37 points. The Windows taskbar can be on any edge.
  let volatileRegions: ReadonlyArray<ScreenRegion> | undefined =
    process.platform === 'darwin'
      ? [
          {
            x: 0,
            y: 0,
            width: display.width,
            height: Math.ceil(
              (MENU_BAR_POINTS * display.height) / screen.height,
            ),
          },
        ]
      : undefined
  if (process.platform === 'win32')
    void windowsTaskbar(display).then((taskbar) => {
      if (taskbar) volatileRegions = [taskbar]
    })

  // Node is not DPI aware. On a Windows display scaled over 100%, robotjs
  // reports a scaled size and captures only the top-left part of the screen.
  // Capture at the physical size. The mouse keeps the scaled size.
  const pixels =
    process.platform === 'win32'
      ? windowsScreenSize().then(
          (size) => size ?? screen,
          () => screen,
        )
      : Promise.resolve(screen)

  /** Scale a point or a size from the display to the screen. */
  const toScreen = (x: number, y: number) => ({
    x: Math.round((x * screen.width) / display.width),
    y: Math.round((y * screen.height) / display.height),
  })
  const moveTo = (x: number, y: number) => {
    const point = toScreen(x, y)
    robot.moveMouse(point.x, point.y)
  }

  return {
    display,
    environment: currentEnvironment(),
    get volatileRegions() {
      return volatileRegions
    },
    ...(controls && { controls }),
    ...(openControls && { openControls }),
    ...(live && { warmup: startControls }),
    ...(frames && { stopCapture: frames.close }),
    ...(options.browser && { browser: options.browser }),
    ...(openControls && allowMenu && { allowMenu }),
    ...((live || frames) && {
      async close() {
        warmControls?.stop()
        warmFrames?.stop()
      },
    }),
    async screenshot({ signal }: { signal?: AbortSignal } = {}) {
      signal?.throwIfAborted()
      const capture = async () => {
        const size = await pixels
        const bitmap =
          size.width === screen.width && size.height === screen.height
            ? robot.screen.capture()
            : robot.screen.capture(0, 0, size.width, size.height)
        return toPng(bitmap, display.width, display.height)
      }
      // A stopped screenshot must not come back as a robotjs image.
      const fallback = () => (signal?.throwIfAborted(), capture())
      startControls()
      warmFrames?.touch()
      if (frames)
        return stableFrame((s) => frames.capture(s), signal).catch(fallback)
      return useScreenCaptureKit
        ? captureMacScreen(display.width, display.height).catch(fallback)
        : capture()
    },
    async click(x, y, { button, count }) {
      const name = toRobotButton(button)
      moveTo(x, y)
      // robotjs sends a real double click, which macOS needs.
      if (count === 2) return robot.mouseClick(name, true)
      // ponytail: macOS sees a triple click as three single clicks.
      for (let i = 0; i < count; i++) robot.mouseClick(name)
    },
    async move(x, y) {
      moveTo(x, y)
    },
    async mouseDown(button) {
      robot.mouseToggle('down', toRobotButton(button))
    },
    async mouseUp(button) {
      robot.mouseToggle('up', toRobotButton(button))
    },
    async scroll(x, y, deltaX, deltaY) {
      moveTo(x, y)
      const delta = toScreen(deltaX, deltaY)
      // robotjs scrolls right and down for negative values.
      robot.scrollMouse(scrollUnits(-delta.x), scrollUnits(-delta.y))
    },
    async keyDown(key) {
      robot.keyToggle(toRobotKey(key), 'down')
    },
    async keyUp(key) {
      robot.keyToggle(toRobotKey(key), 'up')
    },
    async press(keys, { signal }: { signal?: AbortSignal } = {}) {
      // A symbol goes out as text, so it gets the same check as `type`.
      const typeSymbol = async (symbol: string) => {
        if (options.accessibility !== false) await checkFocus(signal)
        robot.typeString(symbol)
      }
      // Models press Shift and a US key for a symbol, like Shift+8 for "*".
      // On another layout those keys type something else. Send the symbol.
      const [first, second] = keys.map(toRobotKey)
      const symbol =
        keys.length === 2 && first === 'shift' && second
          ? US_SHIFTED[second]
          : undefined
      if (symbol) return typeSymbol(symbol)
      // macOS reads flags on the key event itself. RobotJS clears them on
      // a separate keyToggle, so Command+A would type a literal "a".
      if (process.platform === 'darwin' && robot.keyTap && keys.length > 1) {
        const modifiers = keys.map(toRobotKey)
        const key = modifiers.pop()
        const isModifier = (candidate: string) =>
          ['command', 'shift', 'control', 'alt'].includes(candidate)
        if (key && modifiers.every(isModifier) && !isModifier(key)) {
          try {
            robot.keyTap(key, modifiers)
          } finally {
            // keyTap also sets the flags on key-up. Clear them before typing.
            for (const modifier of modifiers.reverse())
              robot.keyToggle(modifier, 'up')
          }
          return
        }
      }
      // robotjs presses the key that holds a symbol without Shift, so on many
      // Windows layouts "*" types "+". Send one symbol as text instead.
      const [single] = keys
      if (
        process.platform === 'win32' &&
        keys.length === 1 &&
        single?.length === 1 &&
        !/[\p{L}\p{N} ]/u.test(single)
      )
        return typeSymbol(single)
      // Release the pressed keys also when a later key is not valid.
      const pressed: Array<string> = []
      try {
        for (const name of keys.map(toRobotKey)) {
          robot.keyToggle(name, 'down')
          pressed.push(name)
        }
      } finally {
        for (const name of pressed.reverse()) robot.keyToggle(name, 'up')
      }
    },
    async type(text: string, { signal }: { signal?: AbortSignal } = {}) {
      // Keys stay allowed: shortcuts such as the Windows key are system-wide.
      if (options.accessibility !== false) await checkFocus(signal)
      robot.typeString(text)
    },
    async cursorPosition() {
      const { x, y } = robot.getMousePos()
      return {
        x: Math.round((x * display.width) / screen.width),
        y: Math.round((y * display.height) / screen.height),
      }
    },
    async zoom(region) {
      // robotjs does not check the region. A region off the screen can crash Node.
      const size = await pixels
      const toPixels = (px: number, py: number) => ({
        x: Math.round((px * size.width) / display.width),
        y: Math.round((py * size.height) / display.height),
      })
      const start = toPixels(region.x, region.y)
      const end = toPixels(region.x + region.width, region.y + region.height)
      const x = Math.min(Math.max(start.x, 0), size.width - 1)
      const y = Math.min(Math.max(start.y, 0), size.height - 1)
      const width = Math.max(1, Math.min(end.x, size.width) - x)
      const height = Math.max(1, Math.min(end.y, size.height) - y)
      const capture = () => {
        const bitmap = robot.screen.capture(x, y, width, height)
        return toPng(bitmap, bitmap.width, bitmap.height)
      }
      return useScreenCaptureKit
        ? captureMacScreen(width, height, { x, y }).catch(capture)
        : capture()
    },
  } satisfies ComputerDriver
}
