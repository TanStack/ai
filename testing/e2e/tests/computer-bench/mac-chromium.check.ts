import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from '@playwright/test'
import { findMacControl, macControls } from '@tanstack/ai-computer-local'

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
    <style>textarea, #nested > div { display: block; width: 500px; height: 80px }</style>
    <button onclick="this.dataset.pressed = 'yes'"><span>Preview draft</span></button>
    <a href="#" onclick="event.preventDefault(); this.dataset.pressed = 'yes'"><span>Docs link</span></a>
    <span style="display:inline-grid">
      <button style="grid-area:1/1" onclick="document.title='Wrong button'">Covered draft</button>
      <button style="grid-area:1/1;z-index:1">Overlay</button>
    </span>
    <textarea aria-label="Draft"></textarea>
    <textarea aria-label="Break"></textarea>
    <div id="nested" role="textbox" aria-multiline="true" aria-label="Nested"
      contenteditable="true"><div><span><br></span></div></div>
    <textarea aria-label="Other"></textarea>
    <textarea aria-label="Blocked"></textarea>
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
  // The DOM focus event can precede the Mac accessibility update.
  async function focused(
    session: ReturnType<typeof macControls>,
    name: string,
    canInsert?: boolean,
  ) {
    const signal = AbortSignal.timeout(3000)
    for (;;) {
      const controls = await session.observe(signal)
      assert.ok(controls)
      const field = controls.find((c) => c.name === name && c.focused)
      if (
        field &&
        (canInsert === undefined ||
          field.actions.includes('insert') === canInsert)
      )
        return field
      await delay(16, undefined, { signal })
    }
  }
  const other = page.getByRole('textbox', { name: 'Other' })
  const blockedField = page.getByRole('textbox', { name: 'Blocked' })
  const session = macControls({ pid })
  try {
    const display = await page.evaluate(() => ({
      width: screen.width,
      height: screen.height,
    }))
    const find = (name: string) =>
      findMacControl({ pid, role: 'AXButton', name, display })
    await page.getByRole('textbox', { name: 'Draft' }).focus()
    await focused(session, 'Draft')
    assert.ok(await find('Preview draft'))
    assert.equal(await find('Covered draft'), undefined)
    // A refused press ends its session. Each press has its own.
    for (const [role, name, pressed] of [
      ['AXButton', 'Preview draft', true],
      ['AXLink', 'Docs link', true],
      ['AXButton', 'Covered draft', false],
    ] as const) {
      const press = macControls({ pid })
      try {
        const controls = await press.observe()
        const target = controls?.find(
          (control) => control.role === role && control.name === name,
        )
        assert.ok(target)
        assert.equal(
          await press.perform(
            { type: 'press', id: target.id },
            undefined,
            controls,
          ),
          pressed,
        )
      } finally {
        press.close()
      }
    }
    await page.waitForSelector('a[data-pressed=yes]', { timeout: 2000 })
    await page.waitForSelector('button[data-pressed=yes]', { timeout: 2000 })
    assert.notEqual(await page.title(), 'Wrong button')
    for (const name of ['Draft', 'Break']) {
      const editor = page.getByRole('textbox', { name })
      await editor.focus()
      const field = await focused(session, name)
      assert.ok(field.actions.includes('insert'))
      const text =
        name === 'Break' ? '\n' : 'First paragraph 👩‍💻\n\nSecond paragraph'
      const start = performance.now()
      const inserted = await session.perform({
        type: 'insert',
        id: field.id,
        text,
      })
      const insertMs = Math.round(performance.now() - start)
      assert.equal(inserted, true)
      assert.equal(await editor.getAttribute('data-edited'), 'true')
      assert.equal(await editor.inputValue(), text)
      assert.notEqual(await page.title(), 'Submitted')
      console.log({ name, insertMs })
    }

    // Never replace an editor's formatting or the text outside a selection.
    const nested = page.getByRole('textbox', { name: 'Nested' })
    await nested.focus()
    const rich = await focused(session, 'Nested')
    assert.ok(!rich.actions.includes('insert'))
    assert.equal(
      await session.perform({ type: 'fill', id: rich.id, text: 'Whole draft' }),
      true,
    )
    assert.equal(await nested.innerText(), 'Whole draft')
    const draft = page.getByRole('textbox', { name: 'Draft' })
    await draft.focus()
    await draft.evaluate((el: HTMLTextAreaElement) =>
      el.setSelectionRange(0, 2),
    )
    await focused(session, 'Draft', false)
    await draft.selectText()
    const all = await focused(session, 'Draft', true)
    assert.equal(
      await session.perform({
        type: 'insert',
        id: all.id,
        text: 'Replacement',
      }),
      true,
    )
    assert.equal(await draft.inputValue(), 'Replacement')

    await other.focus()
    const current = await focused(session, 'Other')
    assert.ok(current.actions.includes('insert'))
    await blockedField.focus()
    assert.equal(
      await session.perform({ type: 'insert', id: current.id, text: 'unsafe' }),
      false,
    )
    assert.equal(await other.inputValue(), '')
    assert.equal(await blockedField.inputValue(), '')
  } finally {
    session.close()
  }

  // The app can reset the value and move focus during input. Never retry.
  await page.evaluate(() => {
    let attempts = 0
    const moveFocus = () =>
      document
        .querySelector<HTMLTextAreaElement>('textarea[aria-label="Other"]')
        ?.focus()
    document.addEventListener('beforeinput', moveFocus)
    document.addEventListener('input', (event) => {
      document.title = String(++attempts)
      if (event.target instanceof HTMLTextAreaElement) event.target.value = ''
      moveFocus()
    })
  })
  const blocked = macControls({ pid })
  try {
    const field = await focused(blocked, 'Blocked')
    assert.ok(field.actions.includes('insert'))
    assert.equal(
      await blocked.perform({ type: 'insert', id: field.id, text: 'blocked' }),
      false,
    )
    assert.equal(await page.title(), '1')
    assert.equal(await blockedField.getAttribute('data-edited'), 'true')
    assert.equal(await other.getAttribute('data-edited'), null)
    assert.equal(await blockedField.inputValue(), '')
    assert.equal(await other.inputValue(), '')
  } finally {
    blocked.close()
  }
} finally {
  await server.close()
}
