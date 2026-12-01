import { createFileRoute } from '@tanstack/react-router'
import {
  EventType,
  chat,
  chatParamsFromRequest,
  toServerSentEventsResponse,
  toolDefinition,
} from '@tanstack/ai'
import { FakeTextAdapter } from '@tanstack/ai/testing'
import { createMistralText } from '@tanstack/ai-mistral'
import { z } from 'zod'
import type { AdapterYieldChunk, TextOptions } from '@tanstack/ai'

class LateToolArgsAdapter extends FakeTextAdapter<'fake-model'> {
  override async *chatStream(
    options: TextOptions,
  ): AsyncIterable<AdapterYieldChunk> {
    for await (const chunk of super.chatStream(options)) {
      yield chunk
      if (chunk.type === EventType.TOOL_CALL_END) {
        yield {
          type: EventType.TOOL_CALL_ARGS,
          toolCallId: chunk.toolCallId,
          delta: '}',
        }
      }
    }
  }
}

const getWeather = toolDefinition({
  name: 'getWeather',
  description: 'Get the weather for a city',
  inputSchema: z.object({ city: z.string() }),
}).server(({ city }) => ({ forecast: `Sunny in ${city}` }))

async function streamLateToolArgs(request: Request): Promise<Response> {
  const params = await chatParamsFromRequest(request)
  if (new URL(request.url).searchParams.get('provider') === 'mistral') {
    const adapter = createMistralText('mistral-large-latest', 'dummy-key')
    let isFirstRequest = true
    return toServerSentEventsResponse(
      chat({
        ...params,
        adapter,
        tools: [getWeather],
        wrapFetch: () => () => {
          const choices = isFirstRequest
            ? [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: 'mistral01',
                        function: {
                          name: getWeather.name,
                          arguments: '{"city":"Paris"}',
                        },
                      },
                    ],
                  },
                },
                { delta: {}, finish_reason: 'tool_calls' },
                {
                  delta: {
                    tool_calls: [{ index: 0, function: { arguments: '}' } }],
                  },
                },
              ]
            : [{ delta: { content: 'Done.' }, finish_reason: 'stop' }]
          isFirstRequest = false
          const body = choices
            .map(
              (choice) => `data: ${JSON.stringify({ choices: [choice] })}\n\n`,
            )
            .join('')
          return Promise.resolve(new Response(body + 'data: [DONE]\n\n'))
        },
      }),
    )
  }

  const adapter = new LateToolArgsAdapter('fake-model', {})
  adapter.setResponses([
    { toolCalls: [{ name: getWeather.name, input: { city: 'Paris' } }] },
    { text: 'Done.' },
  ])
  return toServerSentEventsResponse(
    chat({ ...params, adapter, tools: [getWeather] }),
  )
}

export const Route = createFileRoute('/api/late-tool-args-wire')({
  server: {
    handlers: {
      POST: ({ request }) => streamLateToolArgs(request),
    },
  },
})
