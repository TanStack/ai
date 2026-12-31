import { createFileRoute } from '@tanstack/react-router'
import { chat, toolDefinition } from '@tanstack/ai'
import { createOllamaChat } from '@tanstack/ai-ollama'
import { z } from 'zod'

const getWeather = toolDefinition({
  name: 'get_weather',
  description: 'Get the weather for a city',
  inputSchema: z.object({ city: z.string() }),
}).server(() => ({ weather: 'sunny' }))

/** Step 1: thinking and a tool call. Step 2: the answer. */
const steps = [
  [
    { content: '', thinking: 'The user wants the weather. ' },
    { content: '', thinking: 'I will call get_weather for Paris.' },
    {
      content: '',
      tool_calls: [
        { function: { name: 'get_weather', arguments: { city: 'Paris' } } },
      ],
    },
  ],
  [{ content: 'It is sunny in Paris.' }],
]

const ndjson = (messages: Array<Record<string, unknown>>) =>
  new Response(
    messages
      .map((message, index) => {
        const done = index === messages.length - 1
        return (
          JSON.stringify({
            model: 'qwen3',
            created_at: new Date().toISOString(),
            message: { role: 'assistant', ...message },
            done,
            ...(done && { done_reason: 'stop' }),
          }) + '\n'
        )
      })
      .join(''),
    { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } },
  )

/**
 * The thinking Ollama streamed on one step of the agent loop goes back on the
 * assistant message of the next request. A scripted `fetch` answers and
 * records the request bodies, because aimock's journal normalizes bodies.
 */
export const Route = createFileRoute('/api/ollama-thinking-replay-wire')({
  server: {
    handlers: {
      POST: async () => {
        const bodies: Array<unknown> = []
        const scripted: typeof fetch = async (input, init) => {
          bodies.push(await new Request(input, init).json())
          return ndjson(steps[bodies.length - 1] ?? [])
        }
        for await (const _ of chat({
          threadId: 'ollama-thinking-replay-wire',
          adapter: createOllamaChat('qwen3'),
          messages: [
            { role: 'user', content: 'What is the weather in Paris?' },
          ],
          tools: [getWeather],
          wrapFetch: () => scripted,
        })) {
          // drain
        }
        return Response.json({ bodies })
      },
    },
  },
})
