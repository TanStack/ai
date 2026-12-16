import { createPlaywrightComputerDriver } from '@tanstack/ai-computer-playwright'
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
  const driver = createPlaywrightComputerDriver({
    page,
    controls: { Post: 'textbox', 'Save draft': 'button' },
  })
  const field = page.getByRole('textbox', { name: 'Post', exact: true })
  const saved = async (text: string) =>
    (await field.getAttribute('data-saved')) === text
  return { driver, saved }
}
