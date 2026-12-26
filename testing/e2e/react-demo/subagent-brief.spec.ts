import { expect, test } from '@playwright/test'

test('searches only on the send where the reader supplied a site', async ({
  page,
}) => {
  const searches: Array<unknown> = []
  await page.route('**/api/subagent-brief', async (route) => {
    const body = route.request().postDataJSON()
    searches.push([
      body.messages.at(-1).content,
      body.forwardedProps?.searchDomain,
    ])
    const { runId, threadId } = body
    const events = [
      { type: 'RUN_STARTED', runId, threadId },
      { type: 'TEXT_MESSAGE_START', messageId: runId, role: 'assistant' },
      {
        type: 'TEXT_MESSAGE_CONTENT',
        messageId: runId,
        delta: `Reply ${searches.length}`,
      },
      { type: 'TEXT_MESSAGE_END', messageId: runId },
      { type: 'RUN_FINISHED', runId, threadId },
    ]
    await route.fulfill({
      contentType: 'text/event-stream',
      body: events
        .map((event) => `data: ${JSON.stringify(event)}\n\n`)
        .join(''),
    })
  })
  await page.goto('/subagent-brief')
  const site = page.getByLabel('Search one site')
  const question = page.getByLabel('Question')
  const send = page.getByRole('button', { name: 'Send', exact: true })
  await question.fill('Private history')
  await send.click()
  await expect(page.getByText('Reply 1')).toBeVisible()
  await site.fill('example.org')
  await expect(page.getByText(/shares your question/)).toBeVisible()
  await question.fill('Squid hearts')
  await send.click()
  await expect(page.getByText('Reply 2')).toBeVisible()
  await expect(site).toHaveValue('')
  await question.fill('One more question')
  await send.click()
  await expect(page.getByText('Reply 3')).toBeVisible()
  expect(searches).toEqual([
    ['Private history', undefined],
    ['Squid hearts', 'example.org'],
    ['One more question', undefined],
  ])
})

test('rejects a site URL before calling either service', async ({
  request,
}) => {
  const response = await request.post('/api/subagent-brief', {
    data: {
      runId: 'site-check',
      threadId: 'sea',
      tools: [],
      context: [],
      forwardedProps: { searchDomain: 'https://example.org' },
      messages: [{ id: 'm1', role: 'user', content: 'Squid hearts' }],
    },
  })
  expect(response.status()).toBe(400)
  expect(await response.text()).toContain('Enter a domain')
})
