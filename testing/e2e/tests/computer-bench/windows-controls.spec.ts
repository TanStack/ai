import assert from 'node:assert/strict'
import { chromium, expect, test } from '@playwright/test'
import {
  findWindowsControl,
  localComputer,
  windowsControls,
} from '@tanstack/ai-computer-local'
import { createComputerUse } from '@tanstack/ai-computer-use'
import { fillForm, form } from './windows-chrome.check.ts'

test('Windows controls stay in the chosen document and refuse stale targets', async () => {
  test.skip(process.platform !== 'win32', 'Requires a Windows desktop.')
  test.setTimeout(60000)
  const server = await chromium.launchServer({
    headless: false,
    args: [
      '--force-renderer-accessibility=complete',
      '--window-position=40,40',
      '--window-size=900,680',
    ],
  })
  try {
    const pid = server.process().pid
    assert.ok(pid)
    const browser = await chromium.connect(server.wsEndpoint())
    const page = await browser.newPage({ viewport: null })
    await page.setContent(
      form +
        `
      <input type="password" aria-label="Secret" value="hidden-password">
      <a href="#private-destination" onclick="event.preventDefault(); document.title = 'Followed'">Preview</a>
      <button disabled onclick="document.title = 'Denied'">Unavailable</button>
      <input type="checkbox" aria-label="Duplicate">
      <input type="checkbox" aria-label="Duplicate" id="mixed">
      <script>document.getElementById('mixed').indeterminate = true</script>
    `,
    )
    await page.bringToFront()
    await page.waitForFunction(() => document.hasFocus())
    const target = await fillForm(pid, page.url(), AbortSignal.timeout(30000))
    const titleField = page.getByRole('textbox', { name: 'Title', exact: true })
    await expect(titleField).toHaveValue('Draft')
    await expect(page.getByRole('checkbox', { name: 'Reviewed' })).toBeChecked()
    await expect(page.locator('output')).toHaveText('Draft saved locally')
    await expect(page.getByRole('checkbox', { name: 'Duplicate' })).toHaveCount(
      2,
    )
    const checkboxLookup = {
      ...target,
      role: 'CheckBox',
      name: 'Duplicate',
      display: localComputer().display,
    } as const
    expect(await findWindowsControl(checkboxLookup)).toBeUndefined()
    await page
      .locator('#mixed')
      .evaluate((box) => box.setAttribute('aria-label', 'Mixed'))
    await expect.poll(() => findWindowsControl(checkboxLookup)).toBeDefined()
    expect(
      await findWindowsControl({ ...checkboxLookup, name: 'Mixed' }),
    ).toBeUndefined()

    const wrong = windowsControls({ ...target, url: page.url() + '#wrong' })
    const hidden = windowsControls(target)
    const editor = windowsControls({ ...target, readText: true })
    const renamed = windowsControls({ ...target, readText: true })
    const links = windowsControls({ ...target, readText: true })
    try {
      expect(await wrong.observe()).toBeUndefined()
      const summary = await hidden.observe()
      assert.ok(summary)
      expect(
        summary.filter((c) => c.role === 'Edit').map((c) => c.name),
      ).toEqual(['Title'])
      expect(
        summary.some((c) => c.role === 'Text' || c.value !== undefined),
      ).toBe(false)
      expect(summary.map((c) => c.name)).not.toContain('Unavailable')

      // A three-state checkbox can go from checked to mixed in one click.
      const reviewed = summary.find(
        (c) => c.role === 'CheckBox' && c.name === 'Reviewed',
      )
      assert.ok(reviewed && reviewed.selected === true)
      const checkbox = page.locator('#check')
      await checkbox.evaluate((box: HTMLInputElement) => {
        let clicks = 0
        box.onclick = () => {
          box.indeterminate = true
          box.dataset.clicks = String(++clicks)
        }
      })
      expect(
        await hidden.perform({
          type: 'select',
          id: reviewed.id,
          selected: false,
        }),
      ).toBe(false)
      await expect(checkbox).toHaveAttribute('data-clicks', '1')

      const visible = await editor.observe()
      assert.ok(visible)
      expect(visible).toContainEqual(
        expect.objectContaining({
          role: 'CheckBox',
          name: 'Reviewed',
          selected: null,
          actions: [],
        }),
      )
      expect(JSON.stringify(visible)).not.toMatch(
        /Secret|hidden-password|private-destination/,
      )
      const field = visible.find((c) => c.role === 'Edit' && c.name === 'Title')
      assert.ok(field)
      await titleField.evaluate((input) =>
        input.replaceWith(input.cloneNode(true)),
      )
      expect(
        await editor.perform({ type: 'fill', id: field.id, text: 'Overwrite' }),
      ).toBe(false)
      await expect(titleField).toHaveValue('Draft')
      await expect(page.getByLabel('Secret')).toHaveValue('hidden-password')

      // Attach the handler to the replacement. The clone lost the original handler.
      await expect(titleField).toHaveAttribute('id', 'titleField')
      await titleField.evaluate((input) => {
        let edits = 0
        input.addEventListener('input', () => {
          input.id = 'renamedTitle'
          input.setAttribute('data-edits', String(++edits))
        })
      })
      const replacement = (await renamed.observe())?.find(
        (c) => c.role === 'Edit' && c.name === 'Title',
      )
      assert.ok(replacement && replacement.value === 'Draft')
      expect(
        await renamed.perform({
          type: 'fill',
          id: replacement.id,
          text: 'Updated',
        }),
      ).toBe(false)
      await expect(titleField).toHaveAttribute('id', 'renamedTitle')
      await expect(titleField).toHaveValue('Updated')
      await expect(titleField).toHaveAttribute('data-edits', '1')
      expect(await renamed.observe()).toBeUndefined()

      const link = (await links.observe())?.find(
        (c) => c.role === 'Hyperlink' && c.name === 'Preview',
      )
      assert.ok(link && link.actions.includes('press'))
      await page
        .getByRole('link')
        .evaluate((a) => a.setAttribute('href', '#changed'))
      expect(await links.perform({ type: 'press', id: link.id })).toBe(false)
      await expect(page).toHaveTitle('Local Windows form')
    } finally {
      wrong.close()
      hidden.close()
      editor.close()
      renamed.close()
      links.close()
    }

    await test.step('Refuse Save if the draft changes during approval', async () => {
      await page.setContent(`
        <label>Title <input value="Draft"></label>
        <button onclick="document.querySelector('output').value++">Save</button>
        <output>0</output>
      `)
      const title = page.getByRole('textbox')
      const saves = page.locator('output')
      const controls = windowsControls(target)
      const computer = createComputerUse({
        driver: localComputer({ controls }),
      })
      // Wait for UI Automation to see the edit without replacing the approval.
      const reader = windowsControls({ ...target, readText: true })
      const readTitle = async () =>
        (await reader.observe())?.find((c) => c.role === 'Edit')
      try {
        for (const revise of [false, true]) {
          await title.focus()
          await expect
            .poll(readTitle)
            .toMatchObject({ focused: true, value: 'Draft' })
          const result = await computer.runPlan({
            plan: () => [{ type: 'press', name: 'Save' }],
            async allow(_, button, list) {
              expect(button.role).toBe('Button')
              const field = list.find((c) => c.role === 'Edit')
              expect(field).toMatchObject({ name: 'Title', focused: true })
              expect(field).not.toHaveProperty('value')
              if (revise) {
                await title.fill('Revised')
                await expect
                  .poll(readTitle)
                  .toMatchObject({ focused: true, value: 'Revised' })
              }
              return true
            },
            verify: async () => {
              await expect(saves).toHaveText('1')
              return true
            },
          })
          expect(result).toEqual(
            revise
              ? { status: 'changed', completed: 0 }
              : { status: 'verified', completed: 1 },
          )
        }
        await expect(title).toHaveValue('Revised')
        await expect(saves).toHaveText('1')
      } finally {
        reader.close()
        controls.close()
        await computer.close()
      }
    })

    await test.step('Press the dialog button once and refuse it after a cover appears', async () => {
      await page.setContent(`
        <style>
          button { position: fixed; left: 400px; top: 180px; width: 160px; height: 48px }
        </style>
        <div role="dialog" aria-modal="true" style="position: fixed; inset: 0; z-index: 50">
          <div contenteditable="true">Draft</div>
          <button id="send"><span>Send draft</span></button>
        </div>
        <div style="position: fixed; inset: 0; z-index: 1">
          <button id="background">Background</button>
        </div>
        <button id="cover" hidden style="z-index: 80">Cover</button>
      `)
      const body = page.locator('body')
      await body.evaluate((element) => {
        element.addEventListener('click', (event) => {
          const button =
            event.target instanceof Element && event.target.closest('button')
          element.dataset.clicks =
            (element.dataset.clicks ?? '') + ((button && button.id) || 'other')
        })
      })
      const draft = page.locator('[contenteditable]')
      const topButton = () =>
        page.evaluate(
          () => document.elementFromPoint(480, 204)?.closest('button')?.id,
        )
      const session = windowsControls(target)
      const observeSend = async () => {
        const send = (await session.observe())?.find(
          (c) => c.role === 'Button' && c.name === 'Send draft',
        )
        assert.ok(send && send.actions.includes('press'))
        return send.id
      }
      try {
        await draft.focus()
        expect(await topButton()).toBe('send')
        // A point lookup here can hide a stale first hit in Chromium.
        const id = await observeSend()
        expect(await observeSend()).toBe(id)
        expect(await session.perform({ type: 'press', id })).toBe(true)
        await expect(body).toHaveAttribute('data-clicks', 'send')

        await draft.focus()
        const cover = page.locator('#cover')
        await cover.evaluate((button) => button.removeAttribute('hidden'))
        expect(await topButton()).toBe('cover')
        const covered = await observeSend()
        expect(await session.perform({ type: 'press', id: covered })).toBe(
          false,
        )
        await expect(body).toHaveAttribute('data-clicks', 'send')

        // Restore the hit on Send so the failed press cannot prime the next lookup.
        const lookup = {
          ...target,
          role: 'Button',
          name: 'Send draft',
          display: localComputer().display,
        } as const
        await cover.evaluate((button) => button.setAttribute('hidden', ''))
        expect(await topButton()).toBe('send')
        expect(await findWindowsControl(lookup)).toBeDefined()
        await cover.evaluate((button) => button.removeAttribute('hidden'))
        expect(await topButton()).toBe('cover')
        expect(await findWindowsControl(lookup)).toBeUndefined()
        await expect(body).toHaveAttribute('data-clicks', 'send')
        await expect(draft).toHaveText('Draft')
      } finally {
        session.close()
      }
    })
  } finally {
    await server.close()
  }
})
