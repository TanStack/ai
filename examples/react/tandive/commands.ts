import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { createTanDive } from './agent.ts'
import type { Plugin } from 'vite'

const command = z.object({
  target: z.enum(['desktop', 'browser']),
  task: z.string().trim().min(1).max(4096),
})

// Only the local web command installs this handler. No desktop API in the build.
export function commands(): Plugin {
  return {
    name: 'tandive-commands',
    apply: 'serve',
    configureServer(server) {
      const origin = 'http://127.0.0.1:3100'
      const token = randomUUID()
      const agent = createTanDive()
      let active: AbortController | undefined
      server.httpServer?.once('listening', () => {
        console.log('Open TanDive on this computer. Keep this link private.')
        console.log(origin + '/#' + token)
      })
      server.httpServer?.once('close', () => {
        active?.abort()
        void agent.close()
      })

      server.middlewares.use('/api/command', async (req, res) => {
        const reply = (status: number, text: string) => {
          res.writeHead(status, {
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'no-store',
          })
          res.end(text)
        }
        if (
          req.method !== 'POST' ||
          req.socket.remoteAddress !== '127.0.0.1' ||
          req.headers.origin !== origin ||
          req.headers.authorization !== 'Bearer ' + token
        ) {
          return reply(403, 'Open the private link printed in the terminal.')
        }
        if (active) return reply(409, 'Another task is running.')
        const controller = new AbortController()
        active = controller
        res.once('close', () => controller.abort())
        try {
          let body = ''
          for await (const chunk of req.setEncoding('utf8')) {
            body += chunk
            if (body.length > 32_768) return reply(413, 'Task too long.')
          }
          const input = command.safeParse(JSON.parse(body))
          if (!input.success)
            return reply(400, 'Enter a task and choose a target.')
          const { task, target } = input.data
          const result = await agent.run(task, target, controller)
          reply(200, result)
        } catch (error) {
          if (controller.signal.aborted) return
          if (error instanceof SyntaxError)
            return reply(400, 'Invalid request.')
          reply(
            500,
            'Task stopped. Check the screen and your model configuration.',
          )
        } finally {
          active = undefined
        }
      })
    },
  }
}
