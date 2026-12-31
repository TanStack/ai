import { createFileRoute } from '@tanstack/react-router'
import { HTTPClient } from '@openrouter/sdk'
import { chat } from '@tanstack/ai'
import {
  createOpenRouterResponsesText,
  createOpenRouterText,
} from '@tanstack/ai-openrouter'

export const Route = createFileRoute('/api/openrouter-audio-wire')({
  server: {
    handlers: {
      POST: async () => {
        const requests: Array<unknown> = []
        const results: Array<Array<string>> = []
        for (const [create, event] of [
          [
            createOpenRouterText,
            {
              id: 'generation',
              model: 'model',
              created: 1,
              object: 'chat.completion.chunk',
              choices: [
                { index: 0, delta: { content: 'Done' }, finish_reason: 'stop' },
              ],
            },
          ],
          [
            createOpenRouterResponsesText,
            {
              type: 'response.completed',
              sequence_number: 1,
              response: {
                id: 'generation',
                model: 'model',
                object: 'response',
                status: 'completed',
                created_at: 1,
                completed_at: 2,
                error: null,
                incomplete_details: null,
                frequency_penalty: null,
                presence_penalty: null,
                instructions: null,
                metadata: null,
                parallel_tool_calls: false,
                temperature: null,
                top_p: null,
                tool_choice: 'auto',
                tools: [],
                output: [
                  {
                    type: 'message',
                    id: 'message',
                    role: 'assistant',
                    status: 'completed',
                    content: [
                      { type: 'output_text', text: 'Done', annotations: [] },
                    ],
                  },
                ],
              },
            },
          ],
        ] as const) {
          const httpClient = new HTTPClient({
            fetcher: async (request) => {
              if (!(request instanceof Request))
                throw new Error('Missing request')
              requests.push(await request.json())
              return new Response(`data: ${JSON.stringify(event)}\n\n`, {
                headers: { 'content-type': 'text/event-stream' },
              })
            },
          })
          const adapter = create('~google/gemini-flash-latest', 'test-key', {
            httpClient,
          })
          const events: Array<string> = []
          for await (const chunk of chat({
            threadId: 'audio-wire',
            adapter,
            messages: [
              {
                id: '1',
                role: 'user',
                parts: [
                  {
                    type: 'audio',
                    source: {
                      type: 'data',
                      value: 'AQIDBA==',
                      mimeType: 'audio/wav; codecs=1',
                    },
                  },
                ],
              },
            ],
          })) {
            events.push(chunk.type)
          }
          results.push(events)
        }
        return Response.json({ requests, results })
      },
    },
  },
})
