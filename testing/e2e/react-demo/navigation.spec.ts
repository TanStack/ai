import { expect, test } from '@playwright/test'

import type { Page } from '@playwright/test'

function waitForMount(page: Page) {
  // Both pages read server key availability on mount, after hydration.
  return page.waitForResponse(
    (response) =>
      response.url().includes('/_serverFn/') &&
      response.request().method() === 'GET',
  )
}

test('switches transport without losing the conversation', async ({ page }) => {
  const calls: Array<string> = []
  await page.route(/\/(api\/tanchat|_serverFn\/.*)$/, async (route) => {
    const request = route.request()
    if (request.method() !== 'POST') return route.continue()
    calls.push(new URL(request.url()).pathname.split('/')[1]!)
    const messageId = 'reply-' + calls.length
    const events = [
      { type: 'RUN_STARTED', threadId: 'guitar-chat', runId: messageId },
      { type: 'TEXT_MESSAGE_START', messageId, role: 'assistant' },
      { type: 'TEXT_MESSAGE_CONTENT', messageId, delta: messageId },
      { type: 'TEXT_MESSAGE_END', messageId },
      { type: 'RUN_FINISHED', threadId: 'guitar-chat', runId: messageId },
    ]
    await route.fulfill({
      contentType: 'text/event-stream',
      headers: { 'x-tss-raw': 'true' },
      body: events
        .map((event) => 'data: ' + JSON.stringify(event) + '\n\n')
        .join(''),
    })
  })
  const mounted = waitForMount(page)
  await page.goto('/')
  await page.getByRole('link', { name: 'Start chatting' }).click()
  await expect(page).toHaveURL(/\/chat$/)
  await mounted
  const input = page.getByRole('textbox')
  await input.fill('Compare two guitars')
  await page.getByRole('button', { name: 'Send message' }).click()
  await expect(page.getByText('reply-1')).toBeVisible()
  await page.getByLabel('Connection').selectOption('fn')
  await input.fill('Which is lighter?')
  await input.press('Enter')
  await expect(page.getByText('reply-2')).toBeVisible()
  await expect(page.getByText('reply-1')).toBeVisible()
  expect(calls).toEqual(['api', '_serverFn'])
})

test('selects a single model for each media provider', async ({ page }) => {
  const mounted = waitForMount(page)
  await page.goto('/')
  await page.getByRole('banner').getByRole('link', { name: 'Media' }).click()
  await mounted
  const model = page.getByRole('combobox')
  for (const [tab, id] of [
    ['Image', 'gpt-image-2'],
    ['Video', 'sora-2'],
  ] as const) {
    await page.getByRole('link', { name: tab, exact: true }).click()
    await page.getByRole('button', { name: 'fal.ai', exact: true }).click()
    await expect(model).toHaveValue(/^fal-ai\//)
    await page.getByRole('button', { name: 'OpenAI', exact: true }).click()
    await expect(model).toHaveValue(id)
  }
})

test('keeps bookmarked Grok transport demos accessible in Media', async ({
  page,
}) => {
  for (const tab of ['image', 'video']) {
    await page.goto('/generations/' + tab)
    await expect(page).toHaveURL(/\/media\?/)
    await expect(page.getByRole('button', { name: 'Server Fn' })).toBeVisible()
    await page.getByRole('link', { name: 'Back to provider selection' }).click()
    await expect(page.getByRole('button', { name: 'fal.ai' })).toBeVisible()
  }
})
