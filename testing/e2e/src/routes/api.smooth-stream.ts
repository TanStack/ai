import { createFileRoute } from '@tanstack/react-router'
import { chat, smoothStream, toServerSentEventsResponse } from '@tanstack/ai'
import { createTextAdapter } from '@/lib/providers'
import { getGuitars } from '@/lib/tools'

/** Answers with text, a tool call and more text, cut into words by `smoothStream`. */
export const Route = createFileRoute('/api/smooth-stream')({
  server: {
    handlers: {
      POST: ({ request }) => {
        const testId = new URL(request.url).searchParams.get('testId')
        const stream = chat({
          ...createTextAdapter(
            'openai',
            undefined,
            undefined,
            testId ?? undefined,
          ),
          threadId: 'smooth-stream',
          messages: [
            {
              role: 'user',
              content: '[text-tool-text] check what guitars we have',
            },
          ],
          tools: [getGuitars],
        })
        return toServerSentEventsResponse(smoothStream(stream))
      },
    },
  },
})
