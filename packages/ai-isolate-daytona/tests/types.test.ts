import { Sandbox as SandboxV0 } from '@daytona/sdk/v0'
import { Sandbox as SandboxV2 } from '@daytona/sdk/v2'
import { describe, expect, expectTypeOf, it } from 'vitest'
import type { DaytonaSandboxLike, DaytonaV2SandboxLike } from '../src/index'

describe('Daytona SDK sandboxes', () => {
  it('accepts a real v0 Sandbox', () => {
    expectTypeOf<SandboxV0>().toExtend<DaytonaSandboxLike>()
    expectTypeOf<SandboxV0>().not.toExtend<DaytonaV2SandboxLike>()
  })

  it('accepts a real v2 Sandbox', () => {
    expectTypeOf<SandboxV2>().toExtend<DaytonaV2SandboxLike>()
    expectTypeOf<SandboxV2>().not.toExtend<DaytonaSandboxLike>()
  })

  it('has runCode only on v2, which is how the driver tells them apart', () => {
    expect('runCode' in SandboxV2.prototype).toBe(true)
    expect('runCode' in SandboxV0.prototype).toBe(false)
  })
})
