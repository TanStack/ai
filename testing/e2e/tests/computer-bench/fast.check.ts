// Checks the choices of the fast resolver, also the ones the bench tasks do
// not reach. Run from testing/e2e: node --import tsx/esm tests/computer-bench/fast.check.ts
import assert from 'node:assert/strict'
import { chromium } from '@playwright/test'
import { fastResolver } from './fast'
import type { FastDecision } from './fast'

const browser = await chromium.launch()
try {
  const page = await browser.newPage({
    viewport: { width: 800, height: 480 },
    offline: true,
  })
  const button = (left: number, green: boolean) =>
    `<button style="position:absolute;top:120px;left:${left}px;width:160px;height:60px;border:1px solid #64748b;background:${green ? '#008040' : '#e2e8f0'}">x</button>`
  async function frameOf(html: string) {
    await page.setContent(`<body style="margin:0">${html}</body>`)
    return page.screenshot({ type: 'png' })
  }
  const signal = new AbortController().signal
  const choose = 'Wait for the green button, then click it.'

  /** Asks a new resolver once. `now` is the page for the fresh frame. */
  async function ask(prompt: string, html: string | undefined, now?: string) {
    const decisions: Array<FastDecision> = []
    const resolve = fastResolver({ page, prompt, fastMs: 0, decisions })
    const frame = html === undefined ? undefined : await frameOf(html)
    const action = await resolve({
      frame,
      messages: [],
      screenshot: () => frameOf(now ?? html ?? ''),
      threadId: 'check',
      signal,
    })
    return { action, reason: decisions[0]?.reason }
  }

  assert.deepEqual(await ask(choose, undefined), {
    action: { type: 'screenshot' },
    reason: 'observe',
  })

  const one = await ask(choose, button(240, true))
  assert.equal(one.reason, 'target')
  assert.ok(one.action?.type === 'click' && Math.abs(one.action.x - 320) < 10)

  const both = button(40, true) + button(240, true)
  assert.deepEqual(await ask(choose, both), {
    action: undefined,
    reason: 'ambiguous',
  })

  // The target moves after the frame the resolver saw.
  const moved = await ask(choose, button(240, true), button(40, true))
  assert.deepEqual(moved, { action: undefined, reason: 'stale' })

  assert.deepEqual(await ask(choose, button(40, false)), {
    action: undefined,
    reason: 'novel state',
  })
  assert.deepEqual(await ask(choose, '<p>Loading...</p>'), {
    action: { type: 'screenshot' },
    reason: 'wait',
  })

  // One refusal holds for the whole task: the next turn skips the fast model.
  const decisions: Array<FastDecision> = []
  const form = fastResolver({
    page,
    prompt: 'Enter TanStack in the name field and click Save.',
    fastMs: 0,
    decisions,
  })
  const turn = {
    frame: await frameOf(button(240, true)),
    messages: [],
    screenshot: () => page.screenshot({ type: 'png' }),
    threadId: 'check',
    signal,
  }
  assert.equal(await form(turn), undefined)
  assert.equal(await form(turn), undefined)
  assert.deepEqual(
    decisions.map((d) => d.reason),
    ['novel task'],
  )
  console.log('fast resolver checks passed')
} finally {
  await browser.close()
}
