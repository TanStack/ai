import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  findWindowsControl,
  listWindowsApplications,
  windowsControls,
  windowsFocusOnDisplay,
} from '../src/windows-control'

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }))
vi.mock('node:child_process', () => ({ spawn }))

const target = { pid: 17, hwnd: 42 }
const lookup = {
  ...target,
  role: 'Button',
  name: 'Save',
  display: { width: 1280, height: 800 },
} as const
const field = {
  id: 5,
  name: 'Note',
  role: 'Edit',
  focused: false,
  actions: ['focus', 'fill'],
}
const fill = { type: 'fill', id: 5, text: 'new\ntext' } as const
const events = new EventEmitter()
const helpers: Array<ReturnType<typeof fakeProcess>> = []
const replies: Array<string> = []
const folders = new Set<string>()

function fakeProcess() {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const requests: Array<unknown> = []
  const child = Object.assign(new EventEmitter(), {
    stdin,
    stdout,
    requests,
    kill: vi.fn(() => {
      child.emit('close', null)
    }),
  })
  stdin.setEncoding('utf8').on('data', (line: string) => {
    const request = JSON.parse(line)
    requests.push(request)
    if (request.type === 'session') return
    const reply = replies.shift()
    if (reply !== undefined) stdout.write(reply)
  })
  return child
}

function answer(...values: Array<unknown>) {
  for (const value of values) replies.push(JSON.stringify(value) + '\r\n')
}

beforeEach(() => {
  vi.stubGlobal(
    'process',
    Object.create(process, {
      platform: { value: 'win32' },
      once: { value: events.once.bind(events) },
      removeListener: { value: events.removeListener.bind(events) },
    }),
  )
  spawn.mockImplementation((file: string) => {
    const child = fakeProcess()

    if (file.endsWith('csc.exe')) {
      queueMicrotask(() => child.emit('close', 0))
    } else {
      folders.add(dirname(file))
      helpers.push(child)
    }
    return child
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  spawn.mockReset()
  replies.length = 0
  helpers.length = 0
})
afterAll(() => {
  events.emit('exit')
  for (const folder of folders) expect(existsSync(folder)).toBe(false)
})

it('shares the compiler across concurrent calls even if one caller cancels', async () => {
  const app = { ...target, name: 'Editor', frontmost: true }
  answer([app], { x: 0, y: 799 })
  const url = 'https://example.test/private'
  const controller = new AbortController()
  const cancelled = windowsControls(target).observe(controller.signal)
  controller.abort(new Error('cancelled during compilation'))
  const [apps, point] = await Promise.all([
    listWindowsApplications(),
    findWindowsControl({ ...lookup, url }),
  ])
  await expect(cancelled).rejects.toThrow('cancelled during compilation')
  expect(apps).toEqual([app])
  expect(point).toEqual({ x: 0, y: 799 })
  expect(helpers.map((h) => h.requests)).toEqual([
    [{ type: 'applications' }],
    [
      {
        type: 'find',
        ...target,
        url,
        role: 'Button',
        name: 'Save',
        width: 1280,
        height: 800,
      },
    ],
  ])
  expect(folders.size).toBe(1)
  for (const [file, args, options] of spawn.mock.calls) {
    expect(options.windowsHide).toBe(true)
    if (!file.endsWith('csc.exe')) expect(args).toEqual([])
  }
  for (const helper of helpers) expect(helper.kill).toHaveBeenCalledOnce()
})

it('refuses extra window data and points outside the driver display', async () => {
  answer([{ ...target, name: 'Editor', frontmost: true, title: 'private' }], {
    x: 1280,
    y: 2,
  })
  expect(await listWindowsApplications()).toEqual([])
  expect(await findWindowsControl(lookup)).toBeUndefined()
})

it('uses one process for a session and closes after a failed write', async () => {
  const options = { ...target, readText: true, url: 'https://example.test/' }
  const session = windowsControls(options)
  const fields = [{ ...field, value: 'old' }]
  answer(fields, true, fields, false)
  expect(await session.observe()).toEqual(fields)
  expect(await session.perform(fill)).toBe(true)
  expect(await session.observe()).toEqual(fields)
  expect(await session.perform(fill)).toBe(false)
  expect(await session.observe()).toBeUndefined()
  session.close()
  session.close()
  expect(helpers).toHaveLength(1)
  expect(helpers[0]?.requests).toEqual([
    { type: 'session', ...options },
    { type: 'observe' },
    fill,
    { type: 'observe' },
    fill,
  ])
  expect(helpers[0]?.kill).toHaveBeenCalledOnce()
})

it.each([
  'null\n',
  '{bad}\n',
  '[]\ntrue\n',
  JSON.stringify([field, field]) + '\n',
  JSON.stringify([{ ...field, value: 'private' }]) + '\n',
  JSON.stringify([{ ...field, actions: ['insert'] }]) + '\n',
])('closes after an unsafe observation %#', async (line) => {
  const session = windowsControls(target)
  replies.push(line)
  expect(await session.observe()).toBeUndefined()
  expect(await session.perform(fill)).toBe(false)
  expect(helpers[0]?.requests).toEqual([
    { type: 'session', ...target, readText: false },
    { type: 'observe' },
  ])
  expect(helpers[0]?.kill).toHaveBeenCalledOnce()
})

it('refuses invalid targets, premature actions and cancelled calls without a process', async () => {
  expect(
    await windowsControls({ ...target, hwnd: 0 }).observe(),
  ).toBeUndefined()
  expect(await findWindowsControl({ ...lookup, pid: 1.5 })).toBeUndefined()
  expect(await windowsControls(target).perform(fill)).toBe(false)
  const signal = AbortSignal.abort(new Error('cancelled'))
  await expect(listWindowsApplications(signal)).rejects.toThrow('cancelled')
  expect(spawn).not.toHaveBeenCalled()
})

it('rejects an older approval even when the control id is unchanged', async () => {
  answer([field], [field], true)
  const session = windowsControls(target)
  const approved = await session.observe()
  const current = await session.observe()
  expect(await session.perform(fill, undefined, approved)).toBe(false)
  expect(helpers[0]?.requests.slice(1)).toEqual([
    { type: 'observe' },
    { type: 'observe' },
  ])
  expect(await session.perform(fill, undefined, current)).toBe(true)
  expect(await session.perform(fill, undefined, current)).toBe(false)
  expect(helpers[0]?.requests.slice(3)).toEqual([fill])
  session.close()
})

it('invalidates the old approval as soon as a new observation starts', async () => {
  answer([field], [field])
  const session = windowsControls(target)
  const approved = await session.observe()
  const pending = session.observe()
  const stale = session.perform(fill, undefined, approved)
  expect(await stale).toBe(false)
  expect(await pending).toEqual([field])
  const signal = AbortSignal.abort(new Error('stop'))
  await expect(session.perform(fill, signal, approved)).rejects.toThrow('stop')
  session.close()
})

async function activeSession() {
  answer([field])
  const session = windowsControls(target)
  expect(await session.observe()).toEqual([field])
  return session
}

it('cancels an active action and never retries the write', async () => {
  const session = await activeSession()
  const controller = new AbortController()
  const result = session.perform(fill, controller.signal)
  controller.abort(new Error('stop'))
  await expect(result).rejects.toThrow('stop')
  expect(await session.perform(fill)).toBe(false)
  expect(helpers[0]?.requests.slice(2)).toEqual([fill])
  expect(helpers[0]?.kill).toHaveBeenCalledOnce()
})

it('stops both requests on overlap', async () => {
  const session = await activeSession()
  const first = session.observe()
  await expect(session.perform(fill)).rejects.toThrow('one control request')
  expect(await first).toBeUndefined()
  expect(helpers[0]?.kill).toHaveBeenCalledOnce()
})

it('stops when the helper closes before a reply', async () => {
  const session = await activeSession()
  const result = session.observe()
  helpers[0]?.stdout.end()
  expect(await result).toBeUndefined()
  expect(helpers[0]?.kill).toHaveBeenCalledOnce()
})

it('stops an unresponsive helper', async () => {
  const session = await activeSession()
  vi.useFakeTimers()
  const result = session.perform(fill)
  await vi.runAllTimersAsync()
  expect(await result).toBe(false)
  expect(helpers[0]?.kill).toHaveBeenCalledOnce()
})

it('fails closed when Windows cannot start the helper', async () => {
  spawn.mockImplementationOnce(() => {
    const child = fakeProcess()
    queueMicrotask(() => child.emit('error', new Error('unavailable')))
    return child
  })
  expect(await listWindowsApplications()).toEqual([])
})

it('reads split UTF-8 replies and requires a new observation after a selection', async () => {
  const item = {
    id: 9,
    role: 'CheckBox',
    name: 'Škola',
    actions: ['select'],
    focused: false,
    selected: true,
  }
  const session = await activeSession()
  const observation = session.observe()
  const bytes = Buffer.from(JSON.stringify([item]) + '\r\n')
  const split = bytes.indexOf('Š') + 1
  expect(split).toBeGreaterThan(0)
  helpers[0]?.stdout.write(bytes.subarray(0, split))
  helpers[0]?.stdout.write(bytes.subarray(split))
  expect(await observation).toEqual([item])
  answer(true)
  expect(
    await session.perform({ type: 'select', id: 9, selected: false }),
  ).toBe(true)
  expect(await session.perform({ type: 'select', id: 9, selected: true })).toBe(
    false,
  )
  expect(helpers[0]?.requests.slice(2)).toEqual([
    { type: 'observe' },
    { type: 'select', id: 9, selected: false },
  ])
  expect(helpers[0]?.kill).toHaveBeenCalledOnce()
})

it('accepts a mixed state only on a read-only checkbox', async () => {
  const mixed = { ...field, role: 'CheckBox', selected: null, actions: [] }
  answer(
    [mixed],
    [{ ...mixed, actions: ['select'] }],
    [{ ...mixed, role: 'RadioButton' }],
  )
  const session = windowsControls(target)
  expect(await session.observe()).toEqual([mixed])
  session.close()
  expect(await windowsControls(target).observe()).toBeUndefined()
  expect(await windowsControls(target).observe()).toBeUndefined()
})

it('never sends unsupported input to the helper', async () => {
  const session = await activeSession()
  expect(
    await session.perform({ type: 'insert', id: 5, text: 'private' }),
  ).toBe(false)
  expect(helpers[0]?.requests).toHaveLength(2)
  expect(helpers[0]?.kill).toHaveBeenCalledOnce()
})

it('asks the helper whether the focused window is on the main display', async () => {
  answer(false, 'yes')
  expect(await windowsFocusOnDisplay()).toBe(false)
  expect(await windowsFocusOnDisplay()).toBeUndefined()
  expect(helpers.map((h) => h.requests)).toEqual([
    [{ type: 'focus' }],
    [{ type: 'focus' }],
  ])
})

/** A copy of the module with no compiled helper and no warning yet. */
async function freshModule() {
  vi.resetModules()
  return import('../src/windows-control')
}

it('removes the helper folders of ended processes before it compiles', async () => {
  const stale = mkdtempSync(join(tmpdir(), 'tanstack-uia-'))
  writeFileSync(join(stale, 'owner.pid'), '424242')
  const live = mkdtempSync(join(tmpdir(), 'tanstack-uia-'))
  writeFileSync(join(live, 'owner.pid'), '434343')
  vi.stubGlobal(
    'process',
    Object.create(process, {
      platform: { value: 'win32' },
      once: { value: events.once.bind(events) },
      removeListener: { value: events.removeListener.bind(events) },
      kill: {
        value: (pid: number) => {
          if (pid === 434343) return true
          throw Object.assign(new Error('no such process'), { code: 'ESRCH' })
        },
      },
    }),
  )
  try {
    const fresh = await freshModule()
    answer([])
    await fresh.listWindowsApplications()
    expect(existsSync(stale)).toBe(false)
    expect(existsSync(live)).toBe(true)
  } finally {
    rmSync(stale, { recursive: true, force: true })
    rmSync(live, { recursive: true, force: true })
  }
})

it('warns once with the compiler error and then reads no controls', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  // Each call compiles again after a failure. Both fail here.
  const failing = () => {
    const child = fakeProcess()
    child.stdout.write(
      'controls.cs(9,5): error CS0170: Use of unassigned field\r\n',
    )
    setTimeout(() => child.emit('close', 1), 10)
    return child
  }
  spawn.mockImplementationOnce(failing).mockImplementationOnce(failing)
  const fresh = await freshModule()
  expect(await fresh.listWindowsApplications()).toEqual([])
  expect(await fresh.listWindowsApplications()).toEqual([])
  expect(warn).toHaveBeenCalledOnce()
  expect(warn.mock.calls[0]?.[0]).toContain(
    'It did not compile: csc.exe exited with code 1. controls.cs(9,5): error CS0170',
  )
  warn.mockRestore()
})

it('warns when the compiled helper does not start', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const fresh = await freshModule()
  spawn.mockImplementation((file: string) => {
    const child = fakeProcess()
    if (file.endsWith('csc.exe')) queueMicrotask(() => child.emit('close', 0))
    else {
      folders.add(dirname(file))
      queueMicrotask(() => child.emit('error', new Error('blocked by policy')))
    }
    return child
  })
  expect(await fresh.listWindowsApplications()).toEqual([])
  expect(warn).toHaveBeenCalledWith(
    expect.stringContaining('It did not start: blocked by policy'),
  )
  warn.mockRestore()
})
