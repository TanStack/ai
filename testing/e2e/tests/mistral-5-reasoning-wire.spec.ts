import { expect, test } from './fixtures'

test.describe('mistral 5 reasoning and document input', () => {
  test('sends the effort and the document, and streams the thinking', async ({
    request,
  }) => {
    const response = await request.post('/api/mistral-5-reasoning-wire')
    expect(response.ok()).toBe(true)
    expect(await response.json()).toEqual({
      model: 'mistral-5-flash',
      reasoningEffort: 'max',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'What is this?' },
            { type: 'document_url', document_url: 'https://example.com/a.pdf' },
          ],
        },
      ],
      thinking: 'Read it.',
      text: 'A contract.',
    })
  })
})
