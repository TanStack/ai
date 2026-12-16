import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'
import { macControls } from '@tanstack/ai-computer-local'

// Playwright owns a temporary browser and checks the page. Only macControls
// writes to the editor, through the same Mac APIs as a live session.
assert.equal(process.platform, 'darwin')
const server = await chromium.launchServer({
  headless: false,
  args: ['--force-renderer-accessibility', '--window-size=960,740'],
})
try {
  const pid = server.process().pid
  assert.ok(pid)
  const browser = await chromium.connect(server.wsEndpoint())
  const page = await browser.newPage({ viewport: null })
  await page.setContent(`
    <style>
      [contenteditable] { white-space: pre-wrap; width: 500px; min-height: 100px }
      #nested > div { min-height: 100px }
    </style>
    <div id="editor" role="textbox" aria-multiline="true" aria-label="Draft"
      contenteditable="true"><div><span><br></span></div></div>
    <div id="nested" role="textbox" aria-multiline="true" aria-label="Nested"
      contenteditable="true"><div><span><br></span></div></div>
    <textarea aria-label="Other"></textarea>
    <script>
      document.addEventListener('input', e => {
        if (e.isTrusted) e.target.dataset.edited = 'true'
      })
      document.addEventListener('keydown', e => {
        if (e.key === 'Enter') document.title = 'Submitted'
      })
    </script>
  `)
  await page.bringToFront()
  await page.waitForFunction(() => document.hasFocus())
  const session = macControls({ pid })
  try {
    // The center hits the editor itself, then its empty child paragraph.
    for (const name of ['Draft', 'Nested']) {
      const editor = page.getByRole('textbox', { name })
      await editor.focus()
      const controls = await session.observe()
      const field = controls?.find((c) => c.name === name && c.focused)
      assert.ok(field && field.actions.includes('insert'))
      const text = 'First paragraph 👩‍💻\n\nSecond paragraph'
      const start = performance.now()
      const inserted = await session.perform({
        type: 'insert',
        id: field.id,
        text,
      })
      const insertMs = Math.round(performance.now() - start)
      assert.equal(inserted, true)
      assert.equal(await editor.getAttribute('data-edited'), 'true')
      await editor.selectText()
      assert.equal(await page.evaluate(() => getSelection()?.toString()), text)
      assert.notEqual(await page.title(), 'Submitted')
      console.log({ name, insertMs })
    }

    const current = (await session.observe())?.find(
      (c) => c.focused && c.name === 'Nested',
    )
    assert.ok(current)
    const other = page.locator('textarea')
    await other.focus()
    assert.equal(
      await session.perform({ type: 'insert', id: current.id, text: 'unsafe' }),
      false,
    )
    assert.equal(await other.inputValue(), '')
  } finally {
    session.close()
  }

  // A page can cancel the edit. A delivered key event alone is not success.
  await page.evaluate(() => {
    let attempts = 0
    document.addEventListener('beforeinput', (event) => {
      document.title = String(++attempts)
      event.preventDefault()
    })
  })
  const blocked = macControls({ pid })
  try {
    const field = (await blocked.observe())?.find(
      (c) => c.focused && c.name === 'Other',
    )
    assert.ok(field)
    assert.equal(
      await blocked.perform({ type: 'insert', id: field.id, text: 'blocked' }),
      false,
    )
    assert.equal(await page.title(), '1')
    assert.equal(await page.locator('textarea').inputValue(), '')
  } finally {
    blocked.close()
  }
} finally {
  await server.close()
}
