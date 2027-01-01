import { describe, expectTypeOf, it } from 'vitest'
import type * as robotjs from '@jitsi/robotjs'
import type { PlatformControls, RobotLike } from '../src/index'

describe('RobotLike', () => {
  it('accepts the real @jitsi/robotjs module', () => {
    expectTypeOf<typeof robotjs>().toExtend<RobotLike>()
  })

  it('requires the Windows handle only on Windows', () => {
    expectTypeOf<{ mac: { pid: number } }>().toExtend<PlatformControls>()
    expectTypeOf<{
      windows: { pid: number }
    }>().not.toExtend<PlatformControls>()
  })
})
