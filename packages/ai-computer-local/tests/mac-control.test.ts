import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  captureMacScreen,
  findMacControl,
  listMacApplications,
  macFocusOnDisplay,
  macControls,
} from '../src/mac-control'

const { childProcess, harness } = vi.hoisted(() => {
  type Reply = 'auto' | 'hang' | 'invalid' | 'drop'
  const state = {
    compile: vi.fn<() => Promise<void>>(async () => {}),
    listing: vi.fn<(signal?: AbortSignal) => Promise<void>>(async () => {}),
    apps: [
      {
        pid: 42,
        bundleId: 'com.apple.TextEdit',
        name: 'TextEdit',
        frontmost: true,
      },
    ],
    appsError: undefined as Error | undefined,
    point: { x: 10, y: 20 } as unknown,
    focus: 'true',
    findError: undefined as Error | undefined,
    reply: 'auto' as Reply,
    observe: [
      {
        id: 1,
        role: 'AXButton',
        name: 'Save',
        actions: ['press'],
        focused: false,
      },
    ],
    perform: true as unknown,
    messages: [] as Array<unknown>,
    children: [] as Array<{
      kill: () => void
      emitError: () => void
      emitExit: (code: number) => void
    }>,
  }

  function execFile(
    file: string,
    args: ReadonlyArray<string> | null | undefined,
    options:
      | object
      | ((error: Error | null, stdout: string, stderr: string) => void),
    callback?: (error: Error | null, stdout: string, stderr: string) => void,
  ) {
    const done = typeof options === 'function' ? options : callback
    const argv = args ?? []
    const stdin = new PassThrough()
    const child = Object.assign(new EventEmitter(), { stdin })
    queueMicrotask(() => {
      if (!done) return
      if (file === '/usr/bin/swiftc') {
        void state.compile().then(
          () => done(null, '', ''),
          (error) => done(error, '', ''),
        )
        return
      }
      if (argv[0] === 'capture') {
        done(null, argv.join(' '), '')
        return
      }
      if (argv[0] === 'focus') {
        done(null, state.focus, '')
        return
      }
      if (argv[0] === 'applications') {
        const signal =
          'signal' in options && options.signal instanceof AbortSignal
            ? options.signal
            : undefined
        void state.listing(signal).then(
          () => done(state.appsError ?? null, JSON.stringify(state.apps), ''),
          (error) => done(error, '', ''),
        )
        return
      }
      if (state.findError) {
        done(state.findError, '', '')
        return
      }
      const stdout =
        typeof state.point === 'string'
          ? state.point
          : JSON.stringify(state.point)
      done(null, stdout, '')
    })
    return child
  }

  const execFileAsync = (
    file: string,
    args?: ReadonlyArray<string> | null,
    options?: object,
  ) => {
    let child: ReturnType<typeof execFile> | undefined
    const promise = new Promise<{ stdout: string; stderr: string }>(
      (resolve, reject) => {
        child = execFile(file, args, options ?? {}, (error, stdout, stderr) => {
          if (error) reject(error)
          else resolve({ stdout, stderr })
        })
      },
    )
    return Object.assign(promise, { child })
  }
  Object.defineProperty(execFile, Symbol.for('nodejs.util.promisify.custom'), {
    value: execFileAsync,
  })

  function spawn() {
    const stdin = new PassThrough()
    const stdout = new PassThrough()
    const child = Object.assign(new EventEmitter(), {
      stdin,
      stdout,
      kill() {
        if (!stdout.writableEnded) stdout.end()
      },
    })
    stdin.on('data', (chunk: Buffer) => {
      for (const line of String(chunk).split('\n')) {
        if (!line) continue
        const message = JSON.parse(line) as { type?: string }
        state.messages.push(message)
        if (!message.type) continue
        if (state.reply === 'hang') return
        if (state.reply === 'drop') {
          stdout.end()
          return
        }
        if (state.reply === 'invalid') {
          stdout.write('not-json\n')
          return
        }
        const body = message.type === 'observe' ? state.observe : state.perform
        stdout.write(`${JSON.stringify(body)}\n`)
      }
    })
    state.children.push({
      kill: () => child.kill(),
      emitError() {
        child.emit('error', new Error('spawn failed'))
        stdin.emit('error', new Error('stdin failed'))
      },
      emitExit: (code) => child.emit('exit', code),
    })
    return child
  }

  return { childProcess: { execFile, spawn }, harness: state }
})

vi.mock('node:child_process', () => childProcess)

const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')

function setPlatform(platform: NodeJS.Platform) {
  Object.defineProperty(process, 'platform', { value: platform })
}

function holdCompile() {
  let finish = () => {}
  harness.compile.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finish = resolve
    }),
  )
  return finish
}

const display = { width: 100, height: 80 }
const query = {
  pid: 7,
  role: 'AXButton' as const,
  name: 'Save',
  display,
}

afterEach(() => {
  harness.compile.mockReset()
  harness.listing.mockReset()
  if (realPlatform) Object.defineProperty(process, 'platform', realPlatform)
  harness.appsError = undefined
  harness.point = { x: 10, y: 20 }
  harness.focus = 'true'
  harness.findError = undefined
  harness.reply = 'auto'
  harness.perform = true
  harness.messages = []
  harness.observe = [
    {
      id: 1,
      role: 'AXButton',
      name: 'Save',
      actions: ['press'],
      focused: false,
    },
  ]
  for (const child of harness.children) child.kill()
  harness.children = []
})

it('rejects invalid and closed targets without starting a helper', async () => {
  setPlatform('darwin')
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
  await expect(
    findMacControl({ ...query, signal: controller.signal }),
  ).rejects.toThrow('cancelled')
  await expect(session.observe(controller.signal)).rejects.toThrow('cancelled')
  await expect(
    session.perform({ type: 'press', id: 1 }, controller.signal),
  ).rejects.toThrow('cancelled')
  session.close()
})

it.each(['linux', 'win32'] as const)(
  'skips Mac control lookup and sessions on %s',
  async (platform) => {
    setPlatform(platform)
    expect(await listMacApplications()).toEqual([])
    expect(await findMacControl(query)).toBeUndefined()
    const session = macControls({ pid: 7 })
    expect(await session.observe()).toBeUndefined()
    expect(await session.perform({ type: 'press', id: 1 })).toBe(false)
    expect(harness.children).toHaveLength(0)
  },
)

it('rejects empty names and invalid sizes without a helper', async () => {
  setPlatform('darwin')
  expect(await findMacControl({ ...query, name: '  ' })).toBeUndefined()
  expect(await findMacControl({ ...query, pid: 0 })).toBeUndefined()
  expect(await findMacControl({ ...query, pid: -1 })).toBeUndefined()
  expect(await findMacControl({ ...query, pid: 1.5 })).toBeUndefined()
  expect(
    await findMacControl({ ...query, display: { width: 0, height: 80 } }),
  ).toBeUndefined()
  expect(
    await findMacControl({ ...query, display: { width: 100, height: -2 } }),
  ).toBeUndefined()
})

describe('macOS helper', () => {
  it('tells whether the element that gets keys is on the main display', async () => {
    setPlatform('darwin')
    for (const [reply, expected] of [
      ['true', true],
      ['false', false],
      ['null', undefined],
    ] as const) {
      harness.focus = reply
      expect(await macFocusOnDisplay()).toBe(expected)
    }
    setPlatform('win32')
    expect(await macFocusOnDisplay()).toBeUndefined()
  })

  it('lists running applications', async () => {
    setPlatform('darwin')
    expect(await listMacApplications()).toEqual(harness.apps)
    expect(await listMacApplications(new AbortController().signal)).toEqual(
      harness.apps,
    )
  })

  it('rejects an application list with a wrong shape', async () => {
    setPlatform('darwin')
    const apps = harness.apps
    harness.apps = [{ ...apps[0]!, pid: '42' as never }]
    try {
      await expect(listMacApplications()).rejects.toThrow(
        'invalid application list',
      )
    } finally {
      harness.apps = apps
    }
  })

  it('cancels listing after the helper starts', async () => {
    setPlatform('darwin')
    const controller = new AbortController()
    harness.listing.mockImplementationOnce(
      (signal) =>
        new Promise((_, reject) => {
          signal?.addEventListener('abort', () => reject(signal.reason), {
            once: true,
          })
        }),
    )
    const pending = listMacApplications(controller.signal)
    await vi.waitFor(() =>
      expect(harness.listing).toHaveBeenCalledWith(controller.signal),
    )
    controller.abort(new Error('cancelled'))
    await expect(pending).rejects.toThrow('cancelled')
  })

  it('returns a point inside the display', async () => {
    setPlatform('darwin')
    harness.point = { x: 10, y: 20 }
    harness.focus = 'true'
    expect(await findMacControl(query)).toEqual({ x: 10, y: 20 })
    expect(
      await findMacControl({ ...query, signal: new AbortController().signal }),
    ).toEqual({ x: 10, y: 20 })
  })

  it('rejects points that are missing or off the display', async () => {
    setPlatform('darwin')
    for (const point of [
      null,
      { x: 1.5, y: 1 },
      { x: -1, y: 1 },
      { x: 100, y: 1 },
      { x: 1, y: -1 },
      { x: 1, y: 80 },
      { x: 1 },
    ]) {
      harness.point = point
      expect(await findMacControl(query)).toBeUndefined()
    }
  })

  it('returns undefined when the locator fails', async () => {
    setPlatform('darwin')
    harness.findError = new Error('helper failed')
    expect(await findMacControl(query)).toBeUndefined()
    harness.findError = undefined
    harness.point = 'not-json'
    expect(await findMacControl(query)).toBeUndefined()
  })

  it('observes controls and performs a step', async () => {
    setPlatform('darwin')
    const session = macControls({
      pid: 9,
      document: 'file:///tmp/doc',
      readText: true,
    })
    expect(await session.observe()).toEqual(harness.observe)
    expect(await session.perform({ type: 'press', id: 1 })).toBe(true)
    expect(harness.messages).toEqual([
      { pid: 9, document: 'file:///tmp/doc', readText: true },
      { type: 'observe' },
      { type: 'press', id: 1 },
    ])
    harness.perform = false
    expect(await session.perform({ type: 'press', id: 1 })).toBe(false)
    session.close()
  })

  it('rejects approval from an older observation even for the same id', async () => {
    setPlatform('darwin')
    const session = macControls({ pid: 9 })
    const approved = await session.observe()
    const current = await session.observe()
    const step = { type: 'press', id: 1 } as const
    expect(await session.perform(step, undefined, approved)).toBe(false)
    expect(harness.messages).not.toContainEqual(step)
    expect(await session.perform(step, undefined, current)).toBe(true)
    session.close()
  })

  it('returns undefined when observe is not an array', async () => {
    setPlatform('darwin')
    harness.observe = { ok: true } as never
    const session = macControls({ pid: 9 })
    expect(await session.observe()).toBeUndefined()
    session.close()
  })

  it('throws when a second request starts while one is busy', async () => {
    setPlatform('darwin')
    harness.reply = 'hang'
    const session = macControls({ pid: 9 })
    const first = session.observe()
    await vi.waitFor(() => expect(harness.children.length).toBe(1))
    await expect(session.observe()).rejects.toThrow(
      'Only one control request may run at a time.',
    )
    session.close()
    expect(await first).toBeUndefined()
  })

  it('returns nothing when the helper stream ends', async () => {
    setPlatform('darwin')
    harness.reply = 'drop'
    const session = macControls({ pid: 9 })
    expect(await session.observe()).toBeUndefined()
    session.close()
  })

  it('returns nothing when the helper writes invalid JSON', async () => {
    setPlatform('darwin')
    harness.reply = 'invalid'
    const session = macControls({ pid: 9 })
    expect(await session.observe()).toBeUndefined()
    session.close()
  })

  it('returns nothing when a control has a wrong shape', async () => {
    setPlatform('darwin')
    const { focused: _, ...row } = harness.observe[0]!
    harness.observe = [row as never]
    const session = macControls({ pid: 9 })
    expect(await session.observe()).toBeUndefined()
    session.close()
  })

  it('warns once when macOS has not given the Accessibility permission', async () => {
    setPlatform('darwin')
    vi.resetModules()
    // A copy of the module with no warning yet.
    const fresh = await import('../src/mac-control')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const session = fresh.macControls({ pid: 9 })
      await session.observe()
      harness.children.at(-1)?.emitExit(1)
      expect(warn).not.toHaveBeenCalled()
      harness.children.at(-1)?.emitExit(2)
      harness.children.at(-1)?.emitExit(2)
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        expect.stringContaining('Give the Accessibility permission'),
      )
      session.close()
    } finally {
      warn.mockRestore()
    }
  })

  it('closes a session that is cancelled during a request', async () => {
    setPlatform('darwin')
    harness.reply = 'hang'
    const controller = new AbortController()
    const session = macControls({ pid: 9 })
    const pending = session.observe(controller.signal)
    await vi.waitFor(() => expect(harness.children.length).toBe(1))
    controller.abort(new Error('cancelled'))
    await expect(pending).rejects.toThrow('cancelled')
    session.close()
  })

  it('does not start a helper after close during compile', async () => {
    setPlatform('darwin')
    vi.resetModules()
    const fresh = await import('../src/mac-control')
    const finish = holdCompile()
    const session = fresh.macControls({ pid: 9 })
    const pending = session.observe()
    await vi.waitFor(() => expect(harness.compile).toHaveBeenCalledOnce())
    session.close()
    finish()
    expect(await pending).toBeUndefined()
    expect(harness.children).toHaveLength(0)
  })

  it('shares a cold compile and retries after it fails', async () => {
    setPlatform('darwin')
    vi.resetModules()
    const fresh = await import('../src/mac-control')
    harness.compile.mockRejectedValueOnce(new Error('compiler failed'))
    const listing = fresh.listMacApplications()
    const point = fresh.findMacControl(query)
    await expect(listing).rejects.toThrow('compiler failed')
    expect(await point).toBeUndefined()
    expect(harness.compile).toHaveBeenCalledOnce()
    expect(await fresh.findMacControl(query)).toEqual(harness.point)
    expect(await fresh.listMacApplications()).toEqual(harness.apps)
    expect(harness.compile).toHaveBeenCalledTimes(2)
  })

  it('aborts each cold caller without stopping another caller’s compile', async () => {
    setPlatform('darwin')
    vi.resetModules()
    const fresh = await import('../src/mac-control')
    const finish = holdCompile()
    const controller = new AbortController()
    const { signal } = controller
    const other = fresh.listMacApplications()
    const pending = [
      fresh.listMacApplications(signal),
      fresh.findMacControl({ ...query, signal }),
      fresh.macControls({ pid: 9 }).observe(signal),
    ]
    await vi.waitFor(() => expect(harness.compile).toHaveBeenCalledOnce())
    const reason = new Error('stopped')
    controller.abort(reason)
    await Promise.all(pending.map((call) => expect(call).rejects.toBe(reason)))
    expect(harness.children).toHaveLength(0)
    finish()
    expect(await other).toEqual(harness.apps)
    expect(harness.compile).toHaveBeenCalledOnce()
  })
})

it('sends display dimensions or a bounded zoom region to the Mac helper', async () => {
  expect(await captureMacScreen(1280, 800)).toBe('capture 1280 800')
  expect(await captureMacScreen(80, 40, { x: 100, y: 20 })).toBe(
    'capture 80 40 100 20',
  )
})
