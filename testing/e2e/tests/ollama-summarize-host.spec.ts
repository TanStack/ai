import { test, expect } from './fixtures'

/**
 * `ollamaSummarize(model, { host })` and `createOllamaSummarize(model,
 * undefined, { host })` ignored `host` and called localhost:11434.
 */
test.describe('ollama — summarize host option', () => {
  test('the summarize factories call the host option', async ({
    request,
    aimockPort,
  }) => {
    const response = await request.post('/api/ollama-summarize-host', {
      data: { aimockPort },
    })
    expect(response.ok()).toBe(true)
    const results = (await response.json()) as Record<string, string>

    expect(Object.keys(results)).toEqual([
      'ollamaSummarize',
      'createOllamaSummarize',
    ])
    for (const [name, summary] of Object.entries(results)) {
      expect(summary, name).toContain('Fender')
    }
  })
})
