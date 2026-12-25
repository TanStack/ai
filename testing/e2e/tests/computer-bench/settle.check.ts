// Run: node --import tsx/esm tests/computer-bench/settle.check.ts
import assert from 'node:assert/strict'
import { settleScreenshot as settle } from '@tanstack/ai-computer-use'

const frame = (n: number) => new Uint8Array([n])
// A screen that shows frame `n` from `at` ms after start.
function screen(steps: Array<[at: number, n: number]>) {
  const start = performance.now()
  let captures = 0
  return {
    capture: async () => {
      captures++
      const t = performance.now() - start
      return frame(steps.filter(([at]) => at <= t).at(-1)![1])
    },
    get captures() {
      return captures
    },
  }
}
const opts = { quietMs: 60, maxMs: 600, pollMs: 10 }

// A delayed update inside the quiet window: the wait skips the stale frame
// and the loading frame.
{
  const s = screen([
    [0, 1],
    [20, 2],
    [60, 3],
  ])
  const t = performance.now()
  const { frame: got, idle } = await settle(s.capture, {
    ...opts,
    seen: frame(1),
  })
  assert.deepEqual([...got, idle], [3, false])
  assert.ok(
    performance.now() - t < 400,
    'returns soon after the page holds still',
  )
}

// A loading frame that holds still for quietMs goes to the model.
{
  const s = screen([
    [0, 1],
    [10, 2],
    [300, 3],
  ])
  assert.deepEqual(
    [...(await settle(s.capture, { ...opts, seen: frame(1) })).frame],
    [2],
  )
}

// No change: the wait stops at maxMs and marks the frame idle.
{
  const s = screen([[0, 1]])
  const t = performance.now()
  const result = await settle(s.capture, { ...opts, seen: frame(1) })
  assert.deepEqual([...result.frame, result.idle], [1, true])
  assert.ok(performance.now() - t >= opts.maxMs)
}

// The first frame has nothing to compare with, so it only waits for quiet.
{
  const s = screen([[0, 1]])
  assert.equal(
    (await settle(s.capture, { ...opts, seen: undefined })).idle,
    false,
  )
}

// An abort stops the wait.
{
  const s = screen([[0, 1]])
  const signal = AbortSignal.timeout(50)
  await assert.rejects(settle(s.capture, { ...opts, seen: frame(1), signal }))
  assert.ok(s.captures < 10)
}

console.log('settle: ok')
