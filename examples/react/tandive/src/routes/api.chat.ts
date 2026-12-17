import { createFileRoute } from '@tanstack/react-router'
import {
  chat,
  chatParamsFromRequest,
  maxIterations,
  toServerSentEventsResponse,
} from '@tanstack/ai'
import { openaiText } from '@tanstack/ai-openai'
import { createComputerUse } from '@tanstack/ai-computer-use'
import { localComputer } from '@tanstack/ai-computer-local'

// One computer for the whole server: your real mouse, keyboard and screen.
const computerUse = createComputerUse({
  driver: localComputer(),
  // Plan the whole task from the front window's buttons, fields and text in
  // one fast request. Fall back to screenshots only when they are not enough.
  execution: {
    strategy: 'predictive',
    planner: openaiText('gpt-6-luna'),
    fallback: openaiText('gpt-6.3-astra'),
  },
})

export async function POST({ request }: { request: Request }) {
  // This route moves your mouse. Refuse requests from other websites.
  if (request.headers.get('origin') !== new URL(request.url).origin) {
    return new Response('Forbidden', { status: 403 })
  }

  const params = await chatParamsFromRequest(request)
  const stream = chat({
    adapter: openaiText('gpt-6.3-astra'),
    messages: params.messages,
    threadId: params.threadId,
    runId: params.runId,
    ...(params.parentRunId ? { parentRunId: params.parentRunId } : {}),
    ...(params.resume ? { resume: params.resume } : {}),
    tools: computerUse.tools,
    middleware: [computerUse.middleware],
    interrupts: [computerUse.interrupt],
    agentLoopStrategy: maxIterations(20),
  })
  return toServerSentEventsResponse(stream)
}

export const Route = createFileRoute('/api/chat')({
  server: {
    handlers: {
      POST,
    },
  },
})
