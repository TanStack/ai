import { expect, it } from 'vitest'
import { listMacApplications, macControls } from '../src/mac-control'

it('rejects invalid and closed targets without starting a helper', async () => {
  for (const pid of [0, -1, 1.5, 2147483648]) {
    const session = macControls({ pid })
    expect(await session.observe()).toBeUndefined()
    expect(await session.perform({ type: 'press', id: 1 })).toBe(false)
    session.close()
  }
  const closed = macControls({ pid: process.pid })
  closed.close()
  closed.close()
  expect(await closed.observe()).toBeUndefined()
})

it('propagates cancellation before starting a helper', async () => {
  const session = macControls({ pid: process.pid })
  const controller = new AbortController()
  controller.abort(new Error('cancelled'))
  await expect(listMacApplications(controller.signal)).rejects.toThrow(
    'cancelled',
  )
  await expect(session.observe(controller.signal)).rejects.toThrow('cancelled')
  await expect(
    session.perform({ type: 'press', id: 1 }, controller.signal),
  ).rejects.toThrow('cancelled')
  session.close()
})
