import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'

// The page's in-memory connection holds back one delta of the first run and
// the rest of the new answer, so the race with `reload()` is the same on every
// run. The new run reuses the old message id. No LLM call is made.
async function reloadAndReleaseOldChunk(
  page: Page,
  options: { stop: boolean },
) {
  await page.goto('/chat-client-reload-late-chunks')
  const send = page.getByRole('button', { name: 'Send' })
  await expect(send).toBeEnabled()
  const transcript = page.getByTestId('transcript').locator('li')

  await send.click()
  await expect(transcript).toHaveText(['Ask', 'old'])

  if (options.stop) {
    await page.getByRole('button', { name: 'Stop' }).click()
  }
  await page.getByRole('button', { name: 'Reload' }).click()
  await expect(transcript).toHaveText(['Ask', 'new'])

  await page.getByRole('button', { name: 'Release old chunk' }).click()
  await expect(page.getByTestId('old-run-drained')).toHaveText('true')
  await expect(transcript).toHaveText(['Ask', 'new'])

  await page.getByRole('button', { name: 'Release rest of new answer' }).click()
  await expect(transcript).toHaveText(['Ask', 'new-more'])
  await expect(
    page.getByTestId('transcript').locator('li[data-role="assistant"]'),
  ).toHaveCount(1)
}

test('reload ignores a late chunk of the replaced run', async ({ page }) => {
  await reloadAndReleaseOldChunk(page, { stop: false })
})

test('reload after stop ignores a late chunk of the stopped run', async ({
  page,
}) => {
  await reloadAndReleaseOldChunk(page, { stop: true })
})
