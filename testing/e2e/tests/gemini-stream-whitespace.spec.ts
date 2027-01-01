import { test, expect } from './fixtures'

test('Gemini preserves mid-stream whitespace-only chunks in chat streams', async ({
  request,
}) => {
  const response = await request.post('/api/gemini-stream-whitespace/chat')
  expect(response.ok()).toBe(true)
  const result = await response.json()
  expect(result).toEqual({
    text: 'Hello\n\nWorld !',
    deltas: ['Hello', '\n\n', 'World', ' ', '!'],
  })
})

test('Gemini preserves mid-stream whitespace-only chunks in structured output streams', async ({
  request,
}) => {
  const response = await request.post(
    '/api/gemini-stream-whitespace/structured',
  )
  expect(response.ok()).toBe(true)
  const result = await response.json()
  expect(result).toEqual({
    object: { greeting: 'foo bar' },
    raw: '{"greeting":"foo bar"}',
  })
})
