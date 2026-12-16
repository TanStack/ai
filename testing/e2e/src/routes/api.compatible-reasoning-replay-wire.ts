import { createFileRoute } from '@tanstack/react-router'
import { chat, toolDefinition } from '@tanstack/ai'
import { openaiCompatibleText } from '@tanstack/ai-openai/compatible'
import { z } from 'zod'

const getWeather = toolDefinition({
  name: 'get_weather',
  description: 'Get the weather for a city',
  inputSchema: z.object({ city: z.string() }),
}).server(() => ({ weather: 'sunny' }))

/** Step 1: thinking and a tool call. Step 2: the answer. */
const steps = [
  [
    { role: 'assistant', reasoning_content: 'The user wants the weather. ' },
    { reasoning_content: 'I will call get_weather for Paris.' },
    {
      tool_calls: [
        {
          index: 0,
          id: 'call_1',
          type: 'function',
          function: { name: 'get_weather', arguments: '{"city":"Paris"}' },
        },
      ],
    },
  ],
  [{ role: 'assistant', content: 'It is sunny in Paris.' }],
]

const sse = (deltas: Array<Record<string, unknown>>) =>
  new Response(
    [
      ...deltas.map((delta, index) =>
        JSON.stringify({
          id: 'chatcmpl-e2e',
          object: 'chat.completion.chunk',
          created: 0,
          model: 'local',
          choices: [
            {
              index: 0,
              delta,
              finish_reason:
                index < deltas.length - 1
                  ? null
                  : delta.tool_calls
                    ? 'tool_calls'
                    : 'stop',
            },
          ],
        }),
      ),
      '[DONE]',
    ]
      .map((data) => `data: ${data}\n\n`)
      .join(''),
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
  )

/**
 * With `replayReasoningAs`, the thinking a provider streamed on one step of
 * the agent loop goes back on the assistant message of the next request
 * (#2202). A scripted `fetch` answers and records the request bodies, because
 * aimock's journal normalizes bodies.
 */
export const Route = createFileRoute('/api/compatible-reasoning-replay-wire')({
  server: {
    handlers: {
      POST: async () => {
        const bodies: Array<unknown> = []
        const scripted: typeof fetch = async (input, init) => {
          bodies.push(await new Request(input, init).json())
          return sse(steps[bodies.length - 1] ?? [])
        }
        for await (const _ of chat({
          threadId: 'compatible-reasoning-replay-wire',
          adapter: openaiCompatibleText('local', {
            baseURL: 'http://localhost:8080/v1',
            apiKey: 'none',
            fetch: scripted,
            replayReasoningAs: 'reasoning_content',
          }),
          messages: [
            { role: 'user', content: 'What is the weather in Paris?' },
          ],
          tools: [getWeather],
        })) {
          // drain
        }
        return Response.json({ bodies })
      },
    },
  },
})
