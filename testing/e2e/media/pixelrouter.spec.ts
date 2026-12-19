import { expect, test } from '@playwright/test'

for (const kind of ['Image', 'Video']) {
  test(
    kind + ' keeps a pending request across models and media tabs',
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
          headers.push(
            (await req.headerValue('x-byok-pixelrouter')) ?? undefined,
          )
          submissions.push(body)
        }
        await route.abort()
      })
      const submit = page.getByRole('button', { name: 'Generate ' + kind })
      await submit.click()
      await expect.poll(() => submissions.length).toBe(1)
      if (kind === 'Image') {
        await page.locator('input[type=file]').setInputFiles({
          name: 'reference.png',
          mimeType: 'image/png',
          buffer: Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
            'base64',
          ),
        })
        const remove = page.getByRole('button', { name: 'Remove reference.png' })
        await expect(remove).toBeVisible()
        await expect(submit).toBeDisabled()
        await remove.click()
        await expect(submit).toBeEnabled()
      }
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
      const other = kind === 'Image' ? 'Video' : 'Image'
      await page.getByRole('button', { name: other, exact: true }).click()
      await page.getByRole('button', { name: kind, exact: true }).click()
      await picker.selectOption(model)
      await page.locator('textarea').first().fill('A quiet lake')
      await submit.click()
      await expect.poll(() => submissions.length).toBe(3)
      expect(headers).toEqual([key, key, key])
      const ids = submissions.map(
        (body) => body.match(/[\da-f]{8}-[\da-f-]{27}/)?.[0],
      )
      expect(ids[0]).toBeTruthy()
      expect(ids).toEqual([ids[0], ids[0], ids[0]])
    },
  )
}
