import { setTimeout as wait } from 'node:timers/promises'
import { localComputer } from '@tanstack/ai-computer-local'
import { playwrightAdapter } from '@tanstack/ai-computer-playwright'
import { createComputerUse } from '@tanstack/ai-computer-use'
import { openaiText } from '@tanstack/ai-openai'

export function createTanDive() {
  const adapter = openaiText('gpt-6.3-astra')
  const computer = createComputerUse({
    driver: localComputer({
      accessibility: true,
      browser: playwrightAdapter({ launch: { headless: false } }),
    }),
    idleTimeout: false,
  })

  async function run(
    task: string,
    target: 'desktop' | 'browser',
    abortController: AbortController,
  ) {
    if (target === 'desktop') {
      await wait(3000, undefined, { signal: abortController.signal })
    }
    const { text, chunks } = await computer.run({
      adapter,
      target,
      task,
      threadId: 'tandive',
      abortController,
    })
    const paused = chunks.some(
      (c) => c.type === 'RUN_FINISHED' && c.outcome?.type === 'interrupt',
    )
    if (paused) return 'Stopped for approval. Check the screen.'
    return text || 'Check the screen.'
  }

  return { run, close: computer.close }
}
