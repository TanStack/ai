import { browserControls } from './session'
import type { BrowserControls } from './session'
import type {
  ComputerDriver,
  ComputerDriverFactory,
  MouseButton,
} from '@tanstack/ai-computer-use'
import type { LaunchOptions, Page } from 'playwright-core'

type PageMouseButton = 'left' | 'right' | 'middle'

/** The slice of a Playwright `Page` the driver uses. */
export interface PlaywrightPageLike {
  /** Only needed for named controls. */
  getByRole?: Page['getByRole']
  viewportSize: () => { width: number; height: number } | null
  screenshot: (options: {
    type: 'png'
    clip?: { x: number; y: number; width: number; height: number }
  }) => Promise<Uint8Array>
  mouse: {
    move: (x: number, y: number) => Promise<void>
    down: (options: { button: PageMouseButton }) => Promise<void>
    up: (options: { button: PageMouseButton }) => Promise<void>
    click: (
      x: number,
      y: number,
      options: { button: PageMouseButton; clickCount: number },
    ) => Promise<void>
    wheel: (deltaX: number, deltaY: number) => Promise<void>
  }
  keyboard: {
    down: (key: string) => Promise<void>
    up: (key: string) => Promise<void>
    press: (key: string) => Promise<void>
    type: (text: string) => Promise<void>
  }
  goBack: () => Promise<unknown>
  goForward: () => Promise<unknown>
  goto: (url: string) => Promise<unknown>
}

/** The slice of a Playwright `BrowserContext` the factory uses. */
export interface PlaywrightContextLike {
  newPage: () => Promise<PlaywrightPageLike>
  close: () => Promise<void>
}

/** The slice of a Playwright `Browser` the factory uses. */
export interface PlaywrightBrowserLike {
  newContext: (options: {
    viewport: { width: number; height: number }
  }) => Promise<PlaywrightContextLike>
  close: () => Promise<void>
}

export interface PlaywrightComputerDriverOptions {
  /** The page to control. It must have a viewport size. */
  page: PlaywrightPageLike
  /** Exact accessible names and roles to expose to runPlan. */
  controls?: BrowserControls
}

export interface PlaywrightComputerOptions {
  /** Exact accessible names and roles to expose on each thread's page. */
  controls?: BrowserControls
  /** The URL that each new page opens. Without it, the page stays blank. */
  startUrl?: string
  /** The viewport of each page in pixels. The default is 1280 x 800. */
  display?: { width: number; height: number }
  /**
   * The browser that makes the pages. Without it, the factory launches
   * Chromium on the first thread. A browser you pass in stays open.
   */
  browser?: PlaywrightBrowserLike
  /** The options for `chromium.launch`. With `browser`, the factory ignores them. */
  launch?: LaunchOptions
}

/**
 * Playwright takes no abort signal. Reject when `signal` aborts, so the
 * caller stops waiting. The page call itself goes on until it ends.
 */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal | undefined) {
  if (!signal) return work
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason)
    // Handle `work` first, so a late rejection is never unhandled.
    work.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
    if (signal.aborted) return onAbort()
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/**
 * Create a computer driver that controls one Playwright page.
 *
 * The driver reads the viewport size once, at create. Key names go to
 * Playwright as they are, because Playwright uses `KeyboardEvent.key` names.
 *
 * @example
 * const driver = createPlaywrightComputerDriver({ page })
 *
 * @throws Error when the page has no viewport size.
 */
export function createPlaywrightComputerDriver({
  page,
  controls,
}: PlaywrightComputerDriverOptions) {
  const display = page.viewportSize()
  if (display === null) {
    throw new Error(
      'The page has no viewport size. Set a viewport on the browser context.',
    )
  }

  async function history(button: 'back' | 'forward') {
    if (button === 'back') await page.goBack()
    else await page.goForward()
  }

  const driver: ComputerDriver = {
    display,
    environment: 'browser',
    ...(controls && { controls: browserControls(page, controls) }),
    screenshot: (options) =>
      untilAborted(page.screenshot({ type: 'png' }), options?.signal),
    async click(x, y, { button, count }) {
      if (button === 'back' || button === 'forward') return history(button)
      await page.mouse.click(x, y, { button, clickCount: count })
    },
    move: (x, y) => page.mouse.move(x, y),
    async mouseDown(button: MouseButton) {
      // ponytail: back and forward navigate once, on mouseUp. mouseDown does nothing for them.
      if (button === 'back' || button === 'forward') return
      await page.mouse.down({ button })
    },
    async mouseUp(button: MouseButton) {
      if (button === 'back' || button === 'forward') return history(button)
      await page.mouse.up({ button })
    },
    async scroll(x, y, deltaX, deltaY) {
      await page.mouse.move(x, y)
      await page.mouse.wheel(deltaX, deltaY)
    },
    keyDown: (key) => page.keyboard.down(key),
    keyUp: (key) => page.keyboard.up(key),
    press: (keys) => page.keyboard.press(keys.join('+')),
    type: (text) => page.keyboard.type(text),
    zoom: (region, options) =>
      untilAborted(
        page.screenshot({ type: 'png', clip: region }),
        options?.signal,
      ),
    navigate: async (url, options) => {
      await untilAborted(page.goto(url), options?.signal)
    },
  }
  return driver
}

/**
 * Create a driver factory that gives each thread its own browser page.
 *
 * Each thread gets its own browser context, with its own cookies and
 * storage. When the thread closes, its context closes. When you pass no
 * `browser`, the factory launches Chromium once, on the first thread, and
 * `close()` on the factory closes it.
 *
 * Without `browser`, the factory launches Chromium on the first thread.
 * Install `playwright-core` and Chromium before that.
 *
 * @param options - The start URL, the display, and the browser or the launch options.
 *
 * @example
 * const computer = createComputerUse({
 *   driver: playwrightComputer({ startUrl: 'https://tanstack.com' }),
 * })
 */
export function playwrightComputer(options: PlaywrightComputerOptions = {}) {
  const { startUrl, browser, launch } = options
  const display = options.display ?? { width: 1280, height: 800 }
  let launched: Promise<PlaywrightBrowserLike> | null = null

  async function launchChromium() {
    const { chromium } = await import('playwright-core')
    return chromium.launch(launch)
  }

  function getBrowser() {
    if (browser !== undefined) return Promise.resolve(browser)
    launched ??= launchChromium().catch((error: unknown) => {
      launched = null
      throw error
    })
    return launched
  }

  const factory: ComputerDriverFactory = {
    display,
    environment: 'browser',
    capabilities: {
      zoom: true,
      cursorPosition: false,
      navigate: true,
      controls: !!options.controls,
    },
    async create({ signal }) {
      const shared = await getBrowser()
      const context = await shared.newContext({ viewport: display })
      try {
        signal?.throwIfAborted()
        const page = await context.newPage()
        if (startUrl !== undefined) {
          await untilAborted(page.goto(startUrl), signal)
        }
        return {
          ...createPlaywrightComputerDriver({
            page,
            controls: options.controls,
          }),
          close: () => context.close(),
        }
      } catch (error) {
        // Keep the page error. A failed close does not replace it.
        await context.close().catch((closeError: unknown) => {
          console.error(
            'Failed to close the Playwright context after setup failed.',
            closeError,
          )
        })
        throw error
      }
    },
    async close() {
      const current = launched
      launched = null
      if (current === null) return
      await (await current).close()
    },
  }
  return factory
}
