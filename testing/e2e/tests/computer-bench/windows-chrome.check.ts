import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import {
  findWindowsControl,
  listWindowsApplications,
  localComputer,
  windowsControls,
} from '@tanstack/ai-computer-local'
import { createComputerUse } from '@tanstack/ai-computer-use'

export const form = `<!doctype html>
<title>Local Windows form</title>
<style>
  body { margin: 32px; font: 20px system-ui }
  label, button, output { display: block; margin-bottom: 18px }
  button, input { font: inherit }
  input[type=checkbox] { width: 22px; height: 22px }
</style>
<label>Title <input id="titleField"></label>
<label><input id="check" type="checkbox"> Reviewed</label>
<button id="save"><span>Save locally</span></button>
<output id="result">Waiting</output>
<script>
  let edited = false
  let changes = 0
  titleField.oninput = () => { edited = titleField.value === 'Draft' }
  check.onchange = () => { changes++ }
  save.onclick = () => {
    result.textContent = edited && titleField.value === 'Draft' && check.checked && changes === 1
      ? 'Draft saved locally' : 'Invalid form'
  }
</script>`

export async function fillForm(pid: number, url: string, signal: AbortSignal) {
  let app
  while (!app) {
    app = (await listWindowsApplications(signal)).find(
      (row) => row.pid === pid && row.frontmost,
    )
    if (!app) await delay(150, undefined, { signal })
  }
  const target = { pid, hwnd: app.hwnd, url }
  const controls = windowsControls({ ...target, readText: true })
  const driver = localComputer({ controls })
  const computer = createComputerUse({ driver })
  try {
    const lookup = {
      ...target,
      role: 'Button',
      name: 'Save locally',
      display: driver.display,
      signal,
    } as const
    while (!(await findWindowsControl(lookup))) {
      const windows = await listWindowsApplications(signal)
      assert.ok(
        windows.some(
          (w) => w.pid === pid && w.hwnd === target.hwnd && w.frontmost,
        ),
        'The form lost focus.',
      )
      await delay(150, undefined, { signal })
    }
    const initial = await controls.observe(signal)
    assert.ok(initial, 'Chrome did not expose the form.')
    const field = initial.find((c) => c.role === 'Edit' && c.name === 'Title')
    const checkbox = initial.find(
      (c) => c.role === 'CheckBox' && c.name === 'Reviewed',
    )
    const button = initial.find(
      (c) => c.role === 'Button' && c.name === 'Save locally',
    )
    assert.ok(field && field.value === '' && field.actions.includes('fill'))
    assert.ok(
      checkbox &&
        checkbox.selected === false &&
        checkbox.actions.includes('select'),
    )
    assert.ok(button && button.actions.includes('press'))
    const result = await computer.runPlan({
      signal,
      plan: () => [
        { type: 'fill', id: field.id, text: 'Draft' },
        { type: 'select', id: checkbox.id, selected: true },
        { type: 'press', id: button.id },
      ],
      allow: (step, current) =>
        (step.type === 'fill' &&
          current.id === field.id &&
          current.role === field.role &&
          current.name === field.name &&
          current.value === '' &&
          step.text === 'Draft') ||
        (step.type === 'select' &&
          current.id === checkbox.id &&
          current.role === checkbox.role &&
          current.name === checkbox.name &&
          current.selected === false &&
          step.selected) ||
        (step.type === 'press' &&
          current.id === button.id &&
          current.role === button.role &&
          current.name === button.name),
      verify: async (list) => {
        // Chrome can publish the output after Invoke returns. Only repeat reads.
        for (let i = 0; i <= 15; i++) {
          if (i > 0) {
            await delay(100, undefined, { signal })
            const next = await controls.observe(signal)
            if (!next) return false
            list = next
          }
          if (
            list.some(
              (c) => c.role === 'Text' && c.value === 'Draft saved locally',
            )
          ) {
            return (
              list.some((c) => c.id === field.id && c.value === 'Draft') &&
              list.some((c) => c.id === checkbox.id && c.selected)
            )
          }
        }
        return false
      },
    })
    assert.deepEqual(result, { status: 'verified', completed: 3 })
    return target
  } finally {
    controls.close()
    await computer.close()
  }
}

if (import.meta.main) {
  assert.equal(process.platform, 'win32')
  const chrome = [
    process.env.ProgramFiles,
    process.env['ProgramFiles(x86)'],
    process.env.LOCALAPPDATA,
  ]
    .filter((base) => base !== undefined)
    .map((base) => join(base, 'Google', 'Chrome', 'Application', 'chrome.exe'))
    .find(existsSync)
  assert.ok(chrome, 'Install Google Chrome first.')
  const stop = new AbortController()
  const cancel = () => stop.abort()
  process.once('SIGINT', cancel)
  process.once('SIGTERM', cancel)
  const dir = await mkdtemp(join(tmpdir(), 'tanstack-form-'))
  try {
    const file = join(dir, 'form.html')
    await writeFile(file, form)
    const url = pathToFileURL(file).href
    console.log('Keep the Local Windows form in front on the main display.')
    const child = spawn(
      chrome,
      [
        `--user-data-dir=${join(dir, 'profile')}`,
        '--new-window',
        '--window-position=40,40',
        '--window-size=900,680',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-mode',
        '--disable-background-networking',
        '--disable-sync',
        '--force-renderer-accessibility=complete',
        url,
      ],
      { stdio: 'ignore' },
    )
    await once(child, 'spawn')
    child.once('exit', cancel)
    try {
      assert.ok(child.pid)
      const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(30000)])
      await fillForm(child.pid, url, signal)
      console.log(
        'Chrome showed “Draft saved locally” after input, one checkbox change and a button press.',
      )
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        const exit = once(child, 'exit', { signal: AbortSignal.timeout(5000) })
        child.kill()
        await exit
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 10 })
  }
}
