import { createFileRoute } from '@tanstack/react-router'
import { chat, summarize } from '@tanstack/ai'
import { createOpenaiChat, createOpenaiSummarize } from '@tanstack/ai-openai'

const DUMMY_KEY = 'sk-e2e-test-dummy-key'
const ERROR_MESSAGE = 'Synthetic upstream failure'

const failingFetch = async () =>
  Response.json(
    {
      error: {
        message: ERROR_MESSAGE,
        type: 'rate_limit_error',
        code: 'rate_limit_exceeded',
      },
    },
    { status: 429 },
  )

export const Route = createFileRoute('/api/non-streaming-run-error')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const activity = new URL(request.url).searchParams.get('activity')

        try {
          if (activity === 'summarize') {
            const { summary } = await summarize({
              threadId: 'non-streaming-run-error',
              adapter: createOpenaiSummarize('gpt-5.2', DUMMY_KEY, {
                fetch: failingFetch,
              }),
              text: '[non-streaming-error] trigger the synthetic failure',
            })
            return Response.json({ rejected: false, text: summary })
          }

          const { text } = await chat({
            threadId: 'non-streaming-run-error',
            adapter: createOpenaiChat('gpt-5.2', DUMMY_KEY, {
              fetch: failingFetch,
            }),
            messages: [
              {
                role: 'user',
                content: '[non-streaming-error] trigger the synthetic failure',
              },
            ],
            stream: false,
          })

          return Response.json({ rejected: false, text })
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          const code =
            error !== null &&
            typeof error === 'object' &&
            'code' in error &&
            typeof error.code === 'string'
              ? error.code
              : null
          const status =
            error !== null &&
            typeof error === 'object' &&
            'status' in error &&
            typeof error.status === 'number'
              ? error.status
              : null

          return Response.json({ rejected: true, message, code, status })
        }
      },
    },
  },
})
