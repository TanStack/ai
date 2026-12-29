import { test, expect } from './fixtures'

// The route is described at `src/routes/api.groq-transcription-fetch.ts`.
test('Groq transcription uses config.fetch and preserves HTTP status on errors', async ({
  request,
}) => {
  const response = await request.post('/api/groq-transcription-fetch')
  expect(response.ok()).toBe(true)
  expect(await response.json()).toEqual({
    configFetchOnly: {
      text: 'transcribed ok',
      headers: {
        configFetch: 'from-config',
        wrapFetch: null,
      },
    },
    configFetchWrapped: {
      text: 'transcribed ok',
      headers: {
        configFetch: 'from-config',
        wrapFetch: 'from-call',
      },
    },
    jsonErrorStatus: {
      message: 'Rate limit exceeded',
      status: 429,
    },
    plainTextErrorStatus: {
      message: 'Groq API error 502',
      status: 502,
    },
    streamError: {
      message: 'Rate limit exceeded',
      code: '429',
    },
  })
})
