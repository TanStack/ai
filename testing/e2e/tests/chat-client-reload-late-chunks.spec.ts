import { expect, test } from '@playwright/test'

// The page's in-memory connection holds back one delta of the first run, so
// the race with `reload()` is the same on every run. No LLM call is made.
test('reload ignores a late chunk of the replaced run', async ({ page }) => {
  await page.goto('/chat-client-reload-late-chunks')
  const send = page.getByRole('button', { name: 'Send' })
  await expect(send).toBeEnabled()
  const transcript = page.getByTestId('transcript').locator('li')

  await send.click()
  await expect(transcript).toHaveText(['Ask', 'old'])

  await page.getByRole('button', { name: 'Reload' }).click()
  await expect(transcript).toHaveText(['Ask', 'new'])

  await page.getByRole('button', { name: 'Release old chunk' }).click()
  await expect(page.getByTestId('old-run-drained')).toHaveText('true')
  await expect(transcript).toHaveText(['Ask', 'new'])
  await expect(
    page.getByTestId('transcript').locator('li[data-role="assistant"]'),
  ).toHaveCount(1)
})
