import { expect, it } from 'vitest'
import { boolean, decide } from '@tanstack/ai'
import { createOpenaiDecider } from '../src/adapters/evaluate'

const png = 'data:image/png;base64,iVBORw=='

function client() {
  const bodies: Array<unknown> = []
  const adapter = createOpenaiDecider('gpt-6-luna', 'test', {
    maxRetries: 0,
    fetch: async (_, init) => {
      bodies.push(JSON.parse(String(init?.body)))
      return Response.json({
        model: 'gpt-6-luna',
        answers: [{ name: 'ready', type: 'predicate', probability: 1 }],
        usage: { input_tokens: 3, output_tokens: 1, total_tokens: 4 },
      })
    },
  })
  return {
    bodies,
    adapter,
    questions: { ready: boolean({ instructions: 'Is the screen ready?' }) },
  }
}

it('keeps the JSON state and sends inline images as ordered input parts', async () => {
  const { bodies, adapter, questions } = client()
  const state = { step: 2 }
  const answer = await decide({
    adapter,
    state,
    questions,
    modelOptions: {
      images: [{ image_url: png }, { image_url: png, detail: 'low' }],
    },
  })
  expect(answer.ready.value).toBe(true)
  expect(bodies[0]).toMatchObject({
    input: [
      {
        role: 'user',
        content: [
          { type: 'input_text', text: '{"step":2}' },
          { type: 'input_image', image_url: png },
          { type: 'input_image', image_url: png, detail: 'low' },
        ],
      },
    ],
  })
  expect(bodies[0]).not.toHaveProperty('images')
  await decide({ adapter, state, questions, modelOptions: { images: [] } })
  expect(bodies[1]).toMatchObject({ input: '{"step":2}' })
})

it('rejects remote images before making a request', async () => {
  const { bodies, adapter, questions } = client()
  await expect(
    decide({
      adapter,
      state: 'screen',
      questions,
      modelOptions: { images: [{ image_url: 'https://example.org/a.png' }] },
    }),
  ).rejects.toThrow('inline base64')
  expect(bodies).toEqual([])
})
