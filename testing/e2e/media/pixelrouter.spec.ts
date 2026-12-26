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
      await page.goto('/media')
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
      await page
        .getByRole('navigation', { name: 'Media' })
        .getByRole('link', { name: kind, exact: true })
        .click()
      const picker = page.getByRole('combobox', { name: 'Model', exact: true })
      await page
        .getByRole('button', { name: 'Pixel Router', exact: true })
        .click()
      await expect(picker).toHaveValue(model)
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
          if (submissions.length >= 2) {
            // A result alone does not guarantee the stream finished.
            const chunks = [
              { type: 'RUN_STARTED', runId: 'run', threadId: 'media-video' },
              {
                type: 'CUSTOM',
                name: 'generation:result',
                value:
                  kind === 'Video'
                    ? { jobId: 'clip', url: '/fixture.mp4' }
                    : { images: [{ url: '/fixture.png' }] },
              },
            ]
            if (submissions.length >= 3) {
              chunks.push({
                type: 'RUN_FINISHED',
                runId: 'run',
                threadId: 'media-video',
              })
            }
            return route.fulfill({
              headers: {
                'x-tss-raw': 'true',
                'content-type': 'text/event-stream',
              },
              body: chunks
                .map((chunk) => 'data: ' + JSON.stringify(chunk) + '\n\n')
                .join(''),
            })
          }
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
        const remove = page.getByRole('button', {
          name: 'Remove reference.png',
        })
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
      await page
        .getByRole('button', { name: 'Pixel Router', exact: true })
        .click()
      await expect(picker).toHaveValue(model)
      await submit.click()
      await expect.poll(() => submissions.length).toBe(2)
      await expect(submit).toBeEnabled()
      const other = kind === 'Image' ? 'Video' : 'Image'
      await page
        .getByRole('navigation', { name: 'Media' })
        .getByRole('link', { name: other, exact: true })
        .click()
      await page
        .getByRole('navigation', { name: 'Media' })
        .getByRole('link', { name: kind, exact: true })
        .click()
      await page
        .getByRole('button', { name: 'Pixel Router', exact: true })
        .click()
      await expect(picker).toHaveValue(model)
      await page.locator('textarea').first().fill('A quiet lake')
      await submit.click()
      await expect.poll(() => submissions.length).toBe(3)
      expect(headers).toEqual([key, key, key])
      const ids = submissions.map(
        (body) => body.match(/[\da-f]{8}-[\da-f-]{27}/)?.[0],
      )
      expect(ids[0]).toBeTruthy()
      expect(ids).toEqual([ids[0], ids[0], ids[0]])
      const selector =
        kind === 'Video'
          ? 'video[src="/fixture.mp4"]'
          : 'img[src="/fixture.png"]'
      await expect(page.locator(selector)).toBeVisible()
      await submit.click()
      await expect.poll(() => submissions.length).toBe(4)
      expect(submissions[3]).not.toContain(ids[0]!)
    },
  )
}
