import { createInterface } from 'node:readline/promises'
import { createTanDive } from './agent.ts'

const agent = createTanDive()
const terminal = createInterface(process.stdin, process.stdout)
const abortController = new AbortController()
const { signal } = abortController
terminal.on('SIGINT', () => terminal.close())
terminal.on('close', () => abortController.abort())

let target: 'desktop' | 'browser' = 'desktop'
console.log('Watch your desktop. Ctrl+C stops TanDive.')
console.log('Enter a task or type /browser, /desktop or /quit.')

try {
  while (!signal.aborted) {
    try {
      const task = (await terminal.question(target + '> ', { signal })).trim()
      if (!task) continue
      if (task === '/quit') break
      if (task === '/browser' || task === '/desktop') {
        target = task === '/browser' ? 'browser' : 'desktop'
        continue
      }
      if (task.startsWith('/')) {
        console.log('Choose /browser, /desktop or /quit.')
        continue
      }
      if (target === 'desktop')
        console.log('Switch to your app in the next 3 seconds.')
      console.log(await agent.run(task, target, abortController))
    } catch (error) {
      if (signal.aborted) break
      console.error(error instanceof Error ? error.message : error)
    }
  }
} finally {
  terminal.close()
  await agent.close()
}
