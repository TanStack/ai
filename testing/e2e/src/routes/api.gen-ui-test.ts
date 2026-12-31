import { createFileRoute } from '@tanstack/react-router'
import {
  chat,
  chatParamsFromRequestBody,
  genUI,
  maxIterations,
  toServerSentEventsResponse,
} from '@tanstack/ai'
import { createGenUiAdapter, parseGenUiMode } from '@/lib/gen-ui-adapters'
import { createTextAdapter } from '@/lib/providers'

export const Route = createFileRoute('/api/gen-ui-test')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const url = new URL(request.url)
        const mode = parseGenUiMode(url.searchParams.get('mode'))
        const aimockPort = Number(url.searchParams.get('aimockPort')) || 4010
        const testId = url.searchParams.get('testId') ?? undefined
        const body = await request.json()
        const params = await chatParamsFromRequestBody(body)
        const adapterOptions = createTextAdapter(
          'openai',
          'gpt-4o-mini',
          aimockPort,
          testId,
        )

        const stream = chat({
          ...adapterOptions,
          messages: params.messages,
          middleware: [genUI({ adapter: createGenUiAdapter(mode) })],
          threadId: params.threadId ?? testId ?? `gen-ui-${mode}`,
          runId: params.runId,
          agentLoopStrategy: maxIterations(5),
        })

        return toServerSentEventsResponse(stream)
      },
    },
  },
})
