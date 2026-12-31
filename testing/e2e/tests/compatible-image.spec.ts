import { test, expect } from './fixtures'

test('compatible image results preserve JPEG and WebP MIME types', async ({
  request,
  aimockPort,
  testId,
}) => {
  const response = await request.post('/api/image', {
    data: {
      provider: 'openai-compatible',
      prompt: '[compatible-image-formats] A guitar',
      threadId: testId,
      aimockPort,
      testId,
    },
  })
  expect(response.ok()).toBe(true)
  const events = (await response.text())
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line) => JSON.parse(line.slice(6)))
  const result = events.find((event) => event.name === 'generation:result')
  expect(result?.value.images).toEqual([
    {
      b64Json: '/9j/4AAQ',
      contentType: 'image/jpeg',
      revisedPrompt: 'A JPEG guitar',
    },
    { b64Json: 'UklGRgAAAABXRUJQ', contentType: 'image/webp' },
  ])
})

test('compatible image generation rejects mixed text and 3D inputs before requesting images', async ({
  request,
  aimockPort,
  testId,
}) => {
  const response = await request.post('/api/image', {
    data: {
      provider: 'openai-compatible',
      prompt: [
        { type: 'text', content: 'A guitar' },
        {
          type: 'model3d',
          source: { type: 'url', value: 'https://example.com/guitar.glb' },
        },
      ],
      threadId: testId,
      aimockPort,
      testId,
    },
  })
  const body = await response.text()
  expect(body).toContain('RUN_ERROR')
  expect(body).toContain('3D model prompt parts')
  const journal = await request.get(
    `http://127.0.0.1:${aimockPort}/v1/_requests`,
  )
  const entries = await journal.json()
  expect(
    entries.filter(
      (entry: { headers?: Record<string, string> }) =>
        entry.headers?.['x-test-id'] === testId,
    ),
  ).toHaveLength(0)
})
