import { chat } from '@tanstack/ai'
import { createGeminiTextInteractions } from '@tanstack/ai-gemini/experimental'
import { expect, test } from './fixtures'

test('Gemini replays signed thoughts and tool calls when storage is off', async ({
  testId,
}) => {
  const bodies: Array<unknown> = []
  const httpOptions = {
    baseUrl: 'https://gemini.invalid',
    fetch: async (_url: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)))
      const first = bodies.length === 1
      const id = first ? 'unstored' : 'done'
      const events = [
        {
          event_type: 'interaction.created',
          interaction: { id, status: 'in_progress' },
        },
        ...(first
          ? [
              { event_type: 'step.start', index: 0, step: { type: 'thought' } },
              {
                event_type: 'step.delta',
                index: 0,
                delta: { type: 'thought_signature', signature: 'opaque' },
              },
              { event_type: 'step.stop', index: 0 },
              {
                event_type: 'step.start',
                index: 1,
                step: {
                  type: 'function_call',
                  id: 'c1',
                  name: 'lookup',
                  arguments: { order: 42 },
                },
              },
              { event_type: 'step.stop', index: 1 },
            ]
          : [
              {
                event_type: 'step.delta',
                index: 0,
                delta: { type: 'text', text: 'Shipped.' },
              },
            ]),
        {
          event_type: 'interaction.completed',
          interaction: { id, status: first ? 'requires_action' : 'completed' },
        },
      ]
      return new Response(
        events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''),
        { headers: { 'content-type': 'text/event-stream' } },
      )
    },
  }
  const adapter = createGeminiTextInteractions('gemini-3.8-flash', 'test-key', {
    httpOptions,
  })
  let text = ''
  for await (const chunk of chat({
    threadId: testId,
    adapter,
    modelOptions: { store: false },
    messages: [{ role: 'user', content: 'Where is order 42?' }],
    tools: [
      {
        name: 'lookup',
        description: 'Find an order',
        execute: async () => 'shipped',
      },
    ],
  })) {
    expect(chunk.type).not.toBe('RUN_ERROR')
    if (chunk.type === 'TEXT_MESSAGE_CONTENT') text += chunk.delta
  }
  expect(text).toBe('Shipped.')
  expect(bodies).toHaveLength(2)
  expect(bodies[1]).not.toHaveProperty('previous_interaction_id')
  expect(bodies[1]).toMatchObject({
    store: false,
    input: [
      {
        type: 'user_input',
        content: [{ type: 'text', text: 'Where is order 42?' }],
      },
      { type: 'thought', signature: 'opaque' },
      {
        type: 'function_call',
        id: 'c1',
        name: 'lookup',
        arguments: { order: 42 },
      },
      {
        type: 'function_result',
        call_id: 'c1',
        name: 'lookup',
        result: 'shipped',
      },
    ],
  })
})
