import { expect, test } from '@playwright/test'

for (const kind of ['Image', 'Video']) {
  test(
    kind + ' keeps a pending request when switching models',
    async ({ page }) => {
      const model = 'pixelrouter-' + kind.toLowerCase()
      const key = 'pr_test_' + '0'.repeat(48)
      const submissions: Array<string> = []
      const headers: Array<string | undefined> = []
      // Exercise the example's in-memory key store without a hardware passkey.
      await page.addInitScript(() => {
        Object.defineProperty(window, 'PublicKeyCredential', {
          value: undefined,
        })
      })
      await page.goto('/')
      const field = page.getByPlaceholder('Paste Pixel Router key…')
      // The key button is rendered before hydration.
      await expect(async () => {
        await page.getByRole('button', { name: 'API keys' }).click()
        await expect(field).toBeVisible({ timeout: 1000 })
      }).toPass({ timeout: 15000 })
      await field.fill(key)
      await field.locator('..').getByRole('button', { name: 'Save' }).click()
      await expect(page.getByText('Your key', { exact: true })).toBeVisible()
      await page.getByRole('button', { name: 'Close', exact: true }).click()
      await page.getByRole('button', { name: kind, exact: true }).click()
      const picker = page
        .locator('select')
        .filter({ has: page.locator('option[value="' + model + '"]') })
      await picker.selectOption(model)
      await page.locator('textarea').first().fill('A quiet lake')
      // Interrupt all submissions before any server function can reach a provider.
      await page.route('**/*', async (route) => {
        const req = route.request()
        if (req.method() !== 'POST') return route.continue()
        const body = req.postData() ?? ''
        if (body.includes(model)) {
          submissions.push(body)
          headers.push(
            (await req.headerValue('x-byok-pixelrouter')) ?? undefined,
          )
        }
        await route.abort()
      })
      const submit = page.getByRole('button', { name: 'Generate ' + kind })
      await submit.click()
      await expect.poll(() => submissions.length).toBe(1)
      await picker.selectOption('all')
      await submit.click()
      await expect(
        page.getByText('Generated ' + kind + 's', { exact: true }),
      ).toBeVisible()
      await expect(submit).toBeEnabled()
      expect(submissions).toHaveLength(1)
      await picker.selectOption(model)
      await submit.click()
      await expect.poll(() => submissions.length).toBe(2)
      expect(headers).toEqual([key, key])
      const ids = submissions.map(
        (body) => body.match(/[\da-f]{8}-[\da-f-]{27}/)?.[0],
      )
      expect(ids[0]).toBeTruthy()
      expect(ids[0]).toBe(ids[1])
    },
  )
}
