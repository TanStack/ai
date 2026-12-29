import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { createComputerUse } from '@tanstack/ai-computer-use'
import {
  findMacControl,
  localComputer,
  macControls,
} from '@tanstack/ai-computer-local'

// An opt-in macOS smoke test. No screenshot, mouse input or model call.
assert.equal(process.platform, 'darwin')
const app = spawn(
  '/usr/bin/swift',
  [fileURLToPath(new URL('mac-window.swift', import.meta.url))],
  {
    stdio: ['pipe', 'pipe', 'inherit'],
  },
)
try {
  const [data] = await once(app.stdout, 'data', {
    signal: AbortSignal.timeout(20000),
  })
  const [width, height] = String(data).trim().split(' ').map(Number)
  const pid = app.pid
  assert.ok(pid)
  const display = { width, height }
  const find = (name: string) =>
    findMacControl({ pid, role: 'AXButton', name, display })
  const start = performance.now()
  const first = await find('Cascade')
  const coldMs = Math.round(performance.now() - start)
  assert.ok(
    first,
    'Unlock the Mac and check Accessibility permission and the test window.',
  )
  assert.ok(
    Math.abs(first.x - 230) < 8 && Math.abs(first.y - (height - 310)) < 8,
  )
  const times = []
  for (let i = 0; i < 9; i++) {
    const t = performance.now()
    assert.deepEqual(await find('Cascade'), first)
    times.push(Math.round(performance.now() - t))
  }
  const scaled = await findMacControl({
    pid,
    role: 'AXButton',
    name: 'Cascade',
    display: { width: 1280, height: 800 },
  })
  assert.ok(
    scaled &&
      Math.abs(scaled.x - (first.x * 1280) / width) < 2 &&
      Math.abs(scaled.y - (first.y * 800) / height) < 2,
  )
  for (const name of ['Unavailable', 'Review', 'Missing'])
    assert.equal(await find(name), undefined)
  console.log({
    coldMs,
    warmMedianMs: times.sort((a, b) => a - b)[4],
    lookups: times.length,
  })
  async function command(value: string) {
    app.stdin.write(value + '\n')
    const [reply] = await once(app.stdout, 'data', {
      signal: AbortSignal.timeout(3000),
    })
    return Number(reply)
  }
  await command('focus')
  const controls = macControls({ pid, readText: true })
  const privateSession = macControls({ pid })
  const computer = createComputerUse({ driver: localComputer({ controls }) })
  try {
    const hidden = await privateSession.observe()
    assert.ok(hidden?.length)
    assert.ok(hidden.every((c) => c.value === undefined))
    const initial = await controls.observe()
    assert.ok(initial)
    assert.equal(initial.filter((c) => c.name === 'Review').length, 2)
    assert.equal(initial.filter((c) => c.role === 'AXTextField').length, 1)
    assert.ok(!JSON.stringify(initial).includes('redacted'))
    assert.ok(!initial.some((c) => c.name === 'Unavailable'))
    const field = initial.find((c) => c.role === 'AXTextField')
    const toggle = initial.find((c) => c.name === 'Wrap')
    assert.ok(field && toggle)
    const started = performance.now()
    const result = await computer.runPlan({
      plan: () => [
        { type: 'focus', id: field.id },
        { type: 'fill', id: field.id, text: 'Ready' },
        { type: 'select', id: toggle.id, selected: true },
      ],
      allow: (step, target) =>
        step.type === 'select'
          ? target.id === toggle.id
          : target.id === field.id,
      verify: (list) =>
        list.some((c) => c.id === toggle.id && c.selected) &&
        list.some((c) => c.id === field.id && c.value === 'Ready'),
    })
    assert.deepEqual(result, { status: 'verified', completed: 3 })
    console.log({ planMs: Math.round(performance.now() - started) })
    const privateField = (await privateSession.observe())?.find(
      (c) => c.role === 'AXTextField',
    )
    assert.ok(privateField)
    // Another observer must not replace the snapshot while approval is pending.
    const interrupted = await computer.runPlan({
      plan: () => [{ type: 'fill', id: field.id, text: 'unsafe' }],
      async allow() {
        await command('change')
        assert.ok(await controls.observe())
        return true
      },
      verify: () => true,
    })
    assert.deepEqual(interrupted, { status: 'changed', completed: 0 })
    assert.equal(
      await privateSession.perform({
        type: 'fill',
        id: privateField.id,
        text: 'unsafe',
      }),
      false,
    )
    const changed = macControls({ pid, readText: true })
    try {
      const after = await changed.observe()
      assert.equal(
        after?.find((c) => c.role === 'AXTextField')?.value,
        'external edit',
      )
    } finally {
      changed.close()
    }

    // The button stays the same. The field used to approve it can change
    // without anyone calling observe() again.
    for (const revise of [false, true]) {
      const save = await computer.runPlan({
        plan: () => [{ type: 'press', name: 'Save' }],
        async allow(_, target, list) {
          if (
            target.role !== 'AXButton' ||
            !list.some((c) => c.id === field.id && c.value === 'external edit')
          )
            return false
          if (revise) await command('revise')
          return true
        },
        verify: async () => (await command('count')) === 1,
      })
      assert.equal(await command('count'), 1)
      assert.deepEqual(
        save,
        revise
          ? { status: 'changed', completed: 0 }
          : { status: 'verified', completed: 1 },
      )
    }
  } finally {
    controls.close()
    privateSession.close()
    await computer.close()
  }
  assert.equal(await controls.observe(), undefined)
} finally {
  app.stdin.end()
}
