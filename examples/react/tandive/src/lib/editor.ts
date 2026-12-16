import {
  createPlaywrightComputerDriver,
  findBrowserControl,
} from '@tanstack/ai-computer-playwright'
import type { ControlSession } from '@tanstack/ai-computer-use'
import type { Page } from 'playwright-core'

export async function openEditor(page: Page) {
  await page.setContent(`
    <style>
      body { background:#fff; color:#192b47; padding:24px; font:18px system-ui }
      label { font-weight:650 }
      textarea { display:block; margin:14px 0; width:100%; height:170px;
        border:1px solid #ccd5e1; border-radius:12px; padding:16px;
        color:inherit; font:20px/1.45 system-ui; resize:none; caret-color:transparent }
      button { float:right; background:#2049cd; color:white; border:0;
        font:600 16px system-ui; padding:12px 22px; border-radius:24px }
      output { color:#087553; line-height:44px; font-weight:600 }
    </style>
    <label>Post<textarea placeholder="What are you building?"></textarea></label>
    <button>Save draft</button><output></output>
    <script>
      document.querySelector('button').onclick = () => {
        const field = document.querySelector('textarea')
        document.querySelector('output').textContent = '✓ Draft saved'
        field.dataset.saved = field.value
        field.readOnly = true
      }
    </script>
  `)
  const driver = createPlaywrightComputerDriver({ page })
  const field = page.getByRole('textbox', { name: 'Post', exact: true })
  const saved = async () =>
    (await field.getAttribute('data-saved')) === (await field.inputValue())
  const controls: ControlSession = {
    async observe() {
      const active = await page.evaluate(() => document.activeElement?.tagName)
      return [
        {
          id: 1,
          role: 'textbox',
          name: 'Post',
          actions: ['fill'],
          focused: active === 'TEXTAREA',
          value: await field.inputValue(),
        },
        {
          id: 2,
          role: 'button',
          name: 'Save draft',
          actions: ['press'],
          focused: active === 'BUTTON',
        },
      ]
    },
    async perform(step, signal) {
      signal?.throwIfAborted()
      if (await saved()) return false
      if (
        step.id === 1 &&
        step.type === 'fill' &&
        !(await field.inputValue())
      ) {
        signal?.throwIfAborted()
        await field.fill(step.text)
        return true
      }
      if (step.id !== 2 || step.type !== 'press') return false
      const point = await findBrowserControl({
        page,
        role: 'button',
        name: 'Save draft',
        signal,
      })
      if (!point) return false
      signal?.throwIfAborted()
      await driver.click(point.x, point.y, { button: 'left', count: 1, signal })
      return true
    },
    close() {},
  }
  return { driver: { ...driver, controls }, saved }
}
