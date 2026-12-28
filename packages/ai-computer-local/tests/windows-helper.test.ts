import { expect, it, vi } from 'vitest'
import { windowsFocusOnDisplay } from '../src/windows-control'

// CI runs on Linux, so this is the only check that windows-control.cs
// compiles. A compile error would otherwise turn off all Windows controls.
it.runIf(process.platform === 'win32')(
  'compiles and starts the Windows control helper',
  async () => {
    const warn = vi.spyOn(console, 'warn')
    // Any reply, true or false, comes from a helper that compiled and ran.
    expect(typeof (await windowsFocusOnDisplay())).toBe('boolean')
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  },
  60_000,
)
