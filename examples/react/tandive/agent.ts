import { setTimeout as wait } from 'node:timers/promises'
import { localComputer } from '@tanstack/ai-computer-local'
import { playwrightAdapter } from '@tanstack/ai-computer-playwright'
import { createComputerUse } from '@tanstack/ai-computer-use'
import { connect, predictive, screenAdapter } from './speed.ts'

export function createTanDive() {
  let socket: Awaited<ReturnType<typeof connect>>
  let activeTask: string | undefined
  const driver = localComputer({
    realtime: true,
    accessibility: { readText: true },
    allowMenu: (path) =>
      path.every((label) => !label.includes(' > ')) &&
      activeTask?.split(/\r?\n|; /).includes('Menu: ' + path.join(' > ')) ===
        true,
    browser: playwrightAdapter({ launch: { headless: false } }),
  })
  driver.warmup?.()
  const lifetime = new AbortController()
  let opening: ReturnType<typeof connect> | undefined = connect(lifetime.signal)
  const computer = createComputerUse({
    driver,
    execution: predictive(() => socket),
    screenshotDelay: {
      quietMs: 40,
      pollMs: 20,
      // The first Mac capture can compile the Swift helper.
      maxMs: process.platform === 'darwin' ? 5000 : 350,
    },
    idleTimeout: false,
  })

  async function run(
    task: string,
    target: 'desktop' | 'browser',
    abortController: AbortController,
  ) {
    if (activeTask !== undefined)
      throw new Error('Wait for the current task to finish.')
    activeTask = task
    try {
      return await execute(task, target, abortController)
    } finally {
      activeTask = undefined
      driver.stopCapture?.()
    }
  }

  async function execute(
    task: string,
    target: 'desktop' | 'browser',
    abortController: AbortController,
  ) {
    const { signal } = abortController
    signal.throwIfAborted()
    const focusMs = Number(process.env.TANDIVE_FOCUS_MS)
    if (target === 'desktop' && focusMs > 0)
      await wait(focusMs, undefined, { signal })
    if (opening) {
      socket = await opening
      opening = undefined
    }
    if (socket && !socket.nextTask()) socket = await connect(signal)
    signal.throwIfAborted()
    const { text, chunks } = await computer.run({
      adapter: screenAdapter(socket),
      target,
      task,
      threadId: target === 'browser' ? 'tandive' : undefined,
      abortController,
    })
    const paused = chunks.some(
      (c) => c.type === 'RUN_FINISHED' && c.outcome?.type === 'interrupt',
    )
    if (paused) return 'Stopped for approval. Check the screen.'
    return text || 'Check the screen.'
  }

  async function close() {
    lifetime.abort()
    const pending = await opening
    pending?.close()
    socket?.close()
    await driver.close?.()
    await computer.close()
  }

  return { run, close }
}
