import { expect, test } from '@playwright/test'

test('Vue useChat opens the live subscription on mount, not in a server render', async ({
  page,
}) => {
  await page.goto('/vue-live-chat')
  await expect(page.getByTestId('server-subscriptions')).toHaveText('0')
  await expect(page.getByTestId('is-subscribed')).toHaveText('false')

  await page.getByTestId('mount').click()
  await expect(page.getByTestId('browser-subscriptions')).toHaveText('1')
  await expect(page.getByTestId('is-subscribed')).toHaveText('true')

  await page.getByTestId('unmount').click()
  await expect(page.getByTestId('browser-subscriptions')).toHaveText('0')
})
