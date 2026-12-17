import { afterEach, expect, it, vi } from 'vitest'
import { localComputer } from '../src/driver'
import { listMacApplications, macControls } from '../src/mac-control'
import {
  listWindowsApplications,
  windowsControls,
  windowsFocusOnDisplay,
  windowsTaskbar,
} from '../src/windows-control'
import type { RobotLike } from '../src/driver'
import type { ControlSession } from '@tanstack/ai-computer-use'

vi.mock('../src/mac-control', () => ({
  listMacApplications: vi.fn(),
  macControls: vi.fn(),
  macFocusOnDisplay: vi.fn(async () => undefined),
}))
vi.mock('../src/windows-control', () => ({
  listWindowsApplications: vi.fn(),
  windowsControls: vi.fn(),
  windowsTaskbar: vi.fn(async () => undefined),
  windowsFocusOnDisplay: vi.fn(async () => undefined),
  windowsScreenSize: vi.fn(async () => undefined),
}))

const robot = {
  getScreenSize: () => ({ width: 800, height: 500 }),
} as RobotLike
const mac = { pid: 1, bundleId: 'editor.app', name: 'Editor', frontmost: true }
const windows = { pid: 2, hwnd: 4, name: 'Editor', frontmost: true }

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

it.each(['win32', 'darwin'] as const)(
  'selects once on %s and forwards the exact approval',
  async (platform) => {
    vi.stubGlobal(
      'process',
      Object.create(process, { platform: { value: platform } }),
    )
    const native: ControlSession = {
      observe: vi.fn(async () => []),
      perform: vi.fn(async () => true),
      close: vi.fn(),
    }
    vi.mocked(listMacApplications).mockResolvedValue([mac])
    vi.mocked(listWindowsApplications).mockResolvedValue([windows])
    vi.mocked(macControls).mockReturnValue(native)
    vi.mocked(windowsControls).mockReturnValue(native)
    const { controls } = localComputer({
      robot,
      controls: {
        mac: (apps) => apps.find((app) => app.bundleId === 'editor.app'),
        windows: (apps) => apps.find((app) => app.hwnd === 4),
      },
    })
    expect(listMacApplications).not.toHaveBeenCalled()
    expect(listWindowsApplications).not.toHaveBeenCalled()
    const step = { type: 'press', id: 7 } as const
    expect(await controls?.perform(step)).toBe(false)
    const signal = new AbortController().signal
    const observation = await controls?.observe(signal)
    await controls?.perform(step, signal, observation)
    expect(native.perform).toHaveBeenCalledExactlyOnceWith(
      step,
      signal,
      observation,
    )
    expect(vi.mocked(native.perform).mock.calls[0]?.[2]).toBe(observation)
    await controls?.observe(signal)
    if (platform === 'darwin') {
      expect(listMacApplications).toHaveBeenCalledExactlyOnceWith(signal)
      expect(macControls).toHaveBeenCalledExactlyOnceWith(mac)
      expect(listWindowsApplications).not.toHaveBeenCalled()
    } else {
      expect(listWindowsApplications).toHaveBeenCalledExactlyOnceWith(signal)
      expect(windowsControls).toHaveBeenCalledExactlyOnceWith(windows)
      expect(listMacApplications).not.toHaveBeenCalled()
    }
    controls?.close()
    expect(native.close).toHaveBeenCalledTimes(1)
    expect(await controls?.observe()).toBeUndefined()
  },
)

it('retries a failed or aborted listing without selecting twice', async () => {
  vi.stubGlobal(
    'process',
    Object.create(process, { platform: { value: 'darwin' } }),
  )
  const controller = new AbortController()
  vi.mocked(listMacApplications)
    .mockRejectedValueOnce(new Error('Listing failed'))
    .mockImplementationOnce(async () => {
      controller.abort()
      return [mac]
    })
    .mockResolvedValue([mac])
  vi.mocked(macControls).mockReturnValue({
    observe: async () => [],
    perform: async () => false,
    close: vi.fn(),
  })
  const { controls } = localComputer({
    robot,
    controls: { mac: (apps) => apps[0] },
  })
  await expect(controls?.observe()).rejects.toThrow('Listing failed')
  await expect(controls?.observe(controller.signal)).rejects.toThrow()
  expect(macControls).not.toHaveBeenCalled()
  await Promise.all([controls?.observe(), controls?.observe()])
  expect(await controls?.observe()).toEqual([])
  expect(listMacApplications).toHaveBeenCalledTimes(3)
  expect(macControls).toHaveBeenCalledExactlyOnceWith(mac)
  controls?.close()
})

it('does not pick a window later if selection failed or the session closed', async () => {
  vi.stubGlobal(
    'process',
    Object.create(process, { platform: { value: 'darwin' } }),
  )
  vi.mocked(listMacApplications)
    .mockResolvedValueOnce([])
    .mockResolvedValue([mac])
  const setup = () =>
    localComputer({ robot, controls: { mac: (apps) => apps[0] } }).controls
  const controls = setup()
  expect(await controls?.observe()).toBeUndefined()
  expect(await controls?.observe()).toBeUndefined()
  const closed = setup()
  const pending = closed?.observe()
  closed?.close()
  expect(await pending).toBeUndefined()
  expect(macControls).not.toHaveBeenCalled()
})

it.each(['win32', 'darwin'] as const)(
  'accessibility binds only the foreground window per session on %s',
  async (platform) => {
    vi.stubGlobal(
      'process',
      Object.create(process, { platform: { value: platform } }),
    )
    const native: ControlSession = {
      observe: vi.fn(async () => []),
      perform: vi.fn(async () => true),
      close: vi.fn(),
    }
    vi.mocked(macControls).mockReturnValue(native)
    vi.mocked(windowsControls).mockReturnValue(native)
    vi.mocked(listMacApplications)
      .mockResolvedValueOnce([{ ...mac, frontmost: false }, mac])
      .mockResolvedValue([])
    vi.mocked(listWindowsApplications)
      .mockResolvedValueOnce([{ ...windows, frontmost: false }, windows])
      .mockResolvedValue([windows, windows])
    const { openControls } = localComputer({ robot, realtime: false })
    const session = openControls?.()
    await session?.observe()
    await session?.observe()
    session?.close()
    expect(await openControls?.().observe()).toBeUndefined()
    if (platform === 'darwin') {
      expect(macControls).toHaveBeenCalledExactlyOnceWith({
        pid: 1,
        readText: true,
      })
      expect(listWindowsApplications).not.toHaveBeenCalled()
    } else {
      expect(windowsControls).toHaveBeenCalledExactlyOnceWith({
        pid: 2,
        hwnd: 4,
        readText: true,
      })
      expect(listMacApplications).not.toHaveBeenCalled()
    }
  },
)

it('turns automatic controls on by default and honors opt-outs', () => {
  vi.stubGlobal(
    'process',
    Object.create(process, { platform: { value: 'darwin' } }),
  )
  expect(localComputer({ robot }).openControls).toBeDefined()
  expect(
    localComputer({ robot, accessibility: false }).openControls,
  ).toBeUndefined()
  expect(
    localComputer({ robot, controls: { windows } }).openControls,
  ).toBeUndefined()
  vi.stubGlobal(
    'process',
    Object.create(process, { platform: { value: 'linux' } }),
  )
  expect(
    localComputer({ robot, accessibility: true }).openControls,
  ).toBeUndefined()
})

it('falls back to no controls when the native helper fails', async () => {
  vi.stubGlobal(
    'process',
    Object.create(process, { platform: { value: 'darwin' } }),
  )
  vi.mocked(listMacApplications).mockRejectedValueOnce(
    new Error('swiftc not found'),
  )
  const session = localComputer({ robot, realtime: false }).openControls?.()
  await expect(session?.observe()).resolves.toBeUndefined()
  expect(macControls).not.toHaveBeenCalled()
})

it('reads no Windows controls when the foreground window is on another monitor', async () => {
  vi.stubGlobal(
    'process',
    Object.create(process, { platform: { value: 'win32' } }),
  )
  vi.mocked(windowsFocusOnDisplay).mockResolvedValueOnce(false)
  vi.mocked(listWindowsApplications).mockResolvedValue([windows])
  const session = localComputer({ robot, realtime: false }).openControls?.()
  await expect(session?.observe()).resolves.toBeUndefined()
  expect(listWindowsApplications).not.toHaveBeenCalled()
  expect(windowsControls).not.toHaveBeenCalled()
})

it('marks the macOS menu bar as a volatile region', () => {
  vi.stubGlobal(
    'process',
    Object.create(process, { platform: { value: 'darwin' } }),
  )
  expect(localComputer({ robot, realtime: false }).volatileRegions).toEqual([
    { x: 0, y: 0, width: 800, height: 40 },
  ])
  vi.stubGlobal(
    'process',
    Object.create(process, { platform: { value: 'linux' } }),
  )
  expect(
    localComputer({ robot, realtime: false }).volatileRegions,
  ).toBeUndefined()
})

it('marks the Windows taskbar as a volatile region', async () => {
  vi.stubGlobal(
    'process',
    Object.create(process, { platform: { value: 'win32' } }),
  )
  // A taskbar docked on the left edge, as the helper reads it.
  const taskbar = { x: 0, y: 0, width: 40, height: 500 }
  vi.mocked(windowsTaskbar).mockResolvedValueOnce(taskbar)
  const driver = localComputer({ robot, realtime: false })
  expect(windowsTaskbar).toHaveBeenCalledWith({ width: 800, height: 500 })
  await vi.waitFor(() => expect(driver.volatileRegions).toEqual([taskbar]))

  // A helper that cannot read the taskbar leaves the guard as it was.
  const without = localComputer({ robot, realtime: false })
  await vi.mocked(windowsTaskbar).mock.results[1]?.value
  expect(without.volatileRegions).toBeUndefined()
})
