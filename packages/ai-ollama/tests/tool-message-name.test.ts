import { describe, expect, it } from 'vitest'
import { Ollama } from 'ollama'
import { resolveDebugOption } from '@tanstack/ai/adapter-internals'
import { OllamaTextAdapter } from '../src/adapters/text'
import type { ModelMessage } from '@tanstack/ai'

const logger = resolveDebugOption(false)
const model = 'local-model'

function sdk() {
  const bodies: Array<Record<string, unknown>> = []
  const answer = {
    model,
    message: { role: 'assistant', content: 'done' },
    done: true,
    done_reason: 'stop',
  }
  const fetcher: typeof fetch = async (input, init) => {
    const request = new Request(input, init)
    bodies.push(JSON.parse(await request.text()))
    return new Response(JSON.stringify(answer) + '\n', {
      headers: { 'content-type': 'application/x-ndjson' },
    })
  }
  return {
    bodies,
    client: new Ollama({ host: 'https://ollama.invalid', fetch: fetcher }),
  }
}

async function collect(iterable: AsyncIterable<unknown>) {
  for await (const _chunk of iterable) {
    // drain
  }
}

async function sentMessages(messages: Array<ModelMessage>) {
  const mock = sdk()
  await collect(
    new OllamaTextAdapter(mock.client, model).chatStream({
      threadId: 'thread-1',
      logger,
      model,
      messages,
    }),
  )
  const body = mock.bodies[0] as { messages: Array<Record<string, unknown>> }
  return body.messages
}

const assistantWithCall: ModelMessage = {
  role: 'assistant',
  content: 'Checking the schema first.',
  toolCalls: [
    {
      id: 'call-1',
      type: 'function',
      function: { name: 'getSchemaInfo', arguments: '{}' },
    },
  ],
}

describe('Ollama tool message name', () => {
  it('names a tool message after the assistant call that issued it', async () => {
    const sent = await sentMessages([
      { role: 'user', content: 'Analyze the data' },
      assistantWithCall,
      { role: 'tool', content: '{"schemas":{}}', toolCallId: 'call-1' },
    ])

    expect(sent[2]).toMatchObject({
      role: 'tool',
      content: '{"schemas":{}}',
      tool_name: 'getSchemaInfo',
    })
  })

  it('prefers an explicit message name over the call lookup', async () => {
    const sent = await sentMessages([
      { role: 'user', content: 'Analyze the data' },
      assistantWithCall,
      {
        role: 'tool',
        content: '{"schemas":{}}',
        toolCallId: 'call-1',
        name: 'renamedTool',
      },
    ])

    expect(sent[2]).toMatchObject({ tool_name: 'renamedTool' })
  })

  it('leaves the name off when the call is unknown', async () => {
    const sent = await sentMessages([
      { role: 'user', content: 'Analyze the data' },
      { role: 'tool', content: '{"schemas":{}}', toolCallId: 'missing' },
    ])

    expect(sent[1]?.tool_name).toBeUndefined()
  })
})
