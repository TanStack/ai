import { Host, Runtime, toBytes } from 'psychoscript'
import { expect, it, vi } from 'vitest'

// Research only. The driver never accepts snapshots or treats user tools as replayable.
it('resumes a pending read with the same key without repeating completed work', async () => {
  const completed = vi.fn(() => 2)
  const keys: Array<string> = []
  let notify!: () => void
  const waiting = new Promise<void>((resolve) => {
    notify = resolve
  })
  function makeRuntime(ready: boolean) {
    return Runtime.make({
      globals: () => ({
        external_count: Host.fn(completed),
        external_read: Host.fn(
          (_, call) => {
            keys.push(call.key)
            if (ready) return 3
            notify()
            return new Promise((resolve) => {
              call.signal.addEventListener('abort', () => resolve(null), {
                once: true,
              })
            })
          },
          { type: 'async', idempotent: true },
        ),
      }),
    })
  }
  const program = makeRuntime(false).program(
    'const n = external_count(); return n + await external_read()',
  )
  const running = program.run()
  await waiting
  const saved = await program.suspend({ maxBytes: 64_000 })
  await running
  if (saved.ok !== 'suspended') throw new Error('Expected suspension')

  const bytes = toBytes(saved.state)
  const resumed = await makeRuntime(true).resume(bytes).run()
  expect(resumed).toMatchObject({ ok: true, value: 5 })
  expect(completed).toHaveBeenCalledTimes(1)
  expect(keys).toHaveLength(2)
  expect(keys[1]).toBe(keys[0])
})

it('refuses to snapshot an in-flight tool without a replay guarantee', async () => {
  let start!: () => void
  const started = new Promise<void>((resolve) => {
    start = resolve
  })
  let finish!: (value: string) => void
  const pending = new Promise<string>((resolve) => {
    finish = resolve
  })
  const write = vi.fn(() => {
    start()
    return pending
  })
  const runtime = Runtime.make({
    globals: () => ({ external_write: Host.fn(write, { type: 'async' }) }),
  })
  const program = runtime.program('return await external_write()')
  const running = program.run()
  await started
  await expect(program.suspend()).rejects.toBeInstanceOf(Runtime.SuspendError)
  finish('done')
  expect(await running).toMatchObject({ ok: true, value: 'done' })
  expect(write).toHaveBeenCalledTimes(1)
})
