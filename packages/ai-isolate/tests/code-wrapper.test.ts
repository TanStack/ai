import { describe, expect, it } from 'vitest'
import { wrapCode } from '../src/code-wrapper'

describe('wrapCode', () => {
  it('wraps user code in async IIFE', () => {
    const code = 'return 42'
    const result = wrapCode(code)
    expect(result).toContain('(async function()')
    expect(result).toContain(code)
    expect(result).toContain('JSON.stringify(__userResult)')
  })

  it('preserves user code with proper indentation', () => {
    const code = 'const x = 1\nreturn x'
    const result = wrapCode(code)
    expect(result).toContain('const x = 1')
    expect(result).toContain('return x')
  })

  it('propagates a rejected promise from the program', async () => {
    const run = new Function(
      `return ${wrapCode('await Promise.reject(new Error("oops"))').trim()}`,
    )
    await expect(run()).rejects.toThrow('oops')
  })
})
