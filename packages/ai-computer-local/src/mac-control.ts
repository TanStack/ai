/// <reference types="vite/client" />
import { execFile, spawn } from 'node:child_process'
import { rmSync } from 'node:fs'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import source from './mac-control.swift?raw'

import type {
  ComputerControl,
  ControlAction,
  ControlSession,
} from '@tanstack/ai-computer-use'

const run = promisify(execFile)
let helper: Promise<string> | undefined
let warned = false
/** The helper exits with this code when macOS has not given the Accessibility permission. */
const NO_PERMISSION = 2

/** Tell once why the driver has no Mac controls. */
function warnUnavailable(reason: string) {
  if (warned) return
  warned = true
  console.warn(
    `@tanstack/ai-computer-local: the macOS control helper is not available, so the driver reads no controls. ${reason}`,
  )
}

// Only the first opt-in lookup on a Mac needs the Swift compiler. Keep the
// executable private to this process and out of the package install.
async function compile() {
  const dir = await mkdtemp(join(tmpdir(), 'tanstack-ax-'))
  const cleanup = () => rmSync(dir, { recursive: true, force: true })
  const file = join(dir, 'main.swift')
  const binary = join(dir, 'find-control')
  try {
    await writeFile(file, source)
    await run('/usr/bin/swiftc', [file, '-o', binary], { timeout: 30000 })
  } catch (error) {
    cleanup()
    throw error
  }
  process.once('exit', cleanup)
  return binary
}

// A caller may stop waiting without cancelling another session's compiler.
async function getHelper(signal?: AbortSignal) {
  signal?.throwIfAborted()
  helper ??= compile().catch((error: unknown) => {
    helper = undefined
    warnUnavailable(
      `It did not compile: ${error instanceof Error ? error.message.slice(0, 300) : String(error)}`,
    )
    throw error
  })
  if (!signal) return helper
  let abort: (() => void) | undefined
  const stopped = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
  })
  try {
    return await Promise.race([helper, stopped])
  } finally {
    if (abort) signal.removeEventListener('abort', abort)
  }
}

export async function captureMacScreen(
  width: number,
  height: number,
  origin?: { x: number; y: number },
) {
  const binary = await getHelper()
  const args = ['capture', String(width), String(height)]
  if (origin) args.push(String(origin.x), String(origin.y))
  const { stdout } = await run(binary, args, {
    encoding: 'buffer',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 5000,
  })
  return stdout
}

export interface MacApplication {
  pid: number
  bundleId: string
  name: string
  frontmost: boolean
}

function isApplication(row: unknown): row is MacApplication {
  return (
    !!row &&
    typeof row === 'object' &&
    'pid' in row &&
    typeof row.pid === 'number' &&
    'bundleId' in row &&
    typeof row.bundleId === 'string' &&
    'name' in row &&
    typeof row.name === 'string' &&
    'frontmost' in row &&
    typeof row.frontmost === 'boolean'
  )
}

// ponytail: checks the fields this package reads, not each action name.
function isControl(row: unknown): row is ComputerControl {
  return (
    !!row &&
    typeof row === 'object' &&
    'id' in row &&
    typeof row.id === 'number' &&
    'role' in row &&
    typeof row.role === 'string' &&
    'name' in row &&
    typeof row.name === 'string' &&
    'focused' in row &&
    typeof row.focused === 'boolean' &&
    'actions' in row &&
    Array.isArray(row.actions)
  )
}

/** List running Mac apps for the host to choose from. Never activates an app. */
export async function listMacApplications(
  signal?: AbortSignal,
): Promise<Array<MacApplication>> {
  signal?.throwIfAborted()
  if (process.platform !== 'darwin') return []
  const binary = await getHelper(signal)
  signal?.throwIfAborted()
  const { stdout } = await run(binary, ['applications'], {
    signal,
    timeout: 2000,
  })
  const reply: unknown = JSON.parse(stdout)
  if (!Array.isArray(reply) || !reply.every(isApplication))
    throw new Error(
      'The macOS control helper sent an invalid application list.',
    )
  return reply
}

/** Whether the element that gets keys is on the main display, which the driver captures. `undefined` when macOS cannot tell. */
export async function macFocusOnDisplay(signal?: AbortSignal) {
  if (process.platform !== 'darwin') return undefined
  const binary = await getHelper(signal)
  const { stdout } = await run(binary, ['focus'], { signal, timeout: 2000 })
  const reply: unknown = JSON.parse(stdout)
  return typeof reply === 'boolean' ? reply : undefined
}

/**
 * Find one visible, enabled control in the first window of a macOS app.
 * Give the process id and the display of localComputer(). Returns a click
 * point in driver coordinates or undefined when the match is unsafe or
 * unavailable. Never clicks or prompts for permission.
 */
export async function findMacControl({
  pid,
  role,
  name,
  display,
  signal,
}: {
  pid: number
  role:
    | 'AXButton'
    | 'AXCheckBox'
    | 'AXRadioButton'
    | 'AXLink'
    | 'AXTextField'
    | 'AXPopUpButton'
  name: string
  display: { width: number; height: number }
  signal?: AbortSignal
}): Promise<{ x: number; y: number } | undefined> {
  signal?.throwIfAborted()
  const { width, height } = display
  if (
    process.platform !== 'darwin' ||
    !name.trim() ||
    ![pid, width, height].every((n) => Number.isSafeInteger(n) && n > 0)
  )
    return undefined
  try {
    const binary = await getHelper(signal)
    signal?.throwIfAborted()
    const request = run(binary, [], { signal, timeout: 1200, maxBuffer: 4096 })
    request.child.stdin
      ?.on('error', () => {})
      .end(JSON.stringify({ pid, role, name, width, height }) + '\n')
    const { stdout } = await request
    const point = JSON.parse(stdout)
    if (
      point &&
      Number.isInteger(point.x) &&
      point.x >= 0 &&
      point.x < width &&
      Number.isInteger(point.y) &&
      point.y >= 0 &&
      point.y < height
    ) {
      return { x: point.x, y: point.y }
    }
  } catch {
    signal?.throwIfAborted()
  }
  return undefined
}

/**
 * Pin the first observed focused window of a foreground Mac app. The caller
 * owns this session. Close it when the task ends, including after cancellation.
 */
export function macControls({
  pid,
  document,
  readText = false,
}: {
  pid: number
  /** Require this exact AXDocument URL on the focused window. */
  document?: string
  /** Include editable field values and static text in observations. */
  readText?: boolean
}): ControlSession {
  let closed = false
  let busy = false
  let channel: ReturnType<typeof connect> | undefined
  let latest: ReadonlyArray<ComputerControl> | undefined

  function connect(binary: string) {
    const child = spawn(binary, ['session'], {
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    child.on('error', close)
    child.on('exit', (code) => {
      if (code === NO_PERMISSION)
        warnUnavailable(
          'Give the Accessibility permission to the app that runs Node.',
        )
    })
    child.stdin.on('error', close)
    child.stdin.write(JSON.stringify({ pid, readText, document }) + '\n')
    const output = createInterface({ input: child.stdout })
    return { child, lines: output[Symbol.asyncIterator]() }
  }

  function close() {
    closed = true
    channel?.child.kill('SIGKILL')
  }

  async function request(
    step:
      | ControlAction
      | { type: 'observe' }
      | { type: 'switch'; tab: number }
      | { type: 'switch'; app: string }
      | { type: 'menu'; path: ReadonlyArray<string> },
    signal?: AbortSignal,
  ) {
    signal?.throwIfAborted()
    if (
      closed ||
      process.platform !== 'darwin' ||
      !Number.isSafeInteger(pid) ||
      pid <= 0 ||
      pid > 2147483647
    )
      return
    if (busy) throw new Error('Only one control request may run at a time.')
    busy = true
    signal?.addEventListener('abort', close, { once: true })
    let timer
    try {
      const binary = await getHelper(signal)
      signal?.throwIfAborted()
      if (closed) return
      channel ??= connect(binary)
      timer = setTimeout(close, 2000)
      channel.child.stdin.write(JSON.stringify(step) + '\n')
      const { value, done } = await channel.lines.next()
      signal?.throwIfAborted()
      if (done || closed) {
        close()
        return
      }
      return JSON.parse(value) as unknown
    } catch {
      close()
      signal?.throwIfAborted()
      return
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', close)
      busy = false
    }
  }

  return {
    async observe(signal) {
      latest = undefined
      const response = await request({ type: 'observe' }, signal)
      latest =
        Array.isArray(response) && response.every(isControl)
          ? response
          : undefined
      return latest
    },
    async switchTo(target, signal, observation) {
      if (!latest || latest !== observation) return false
      latest = undefined
      return (await request({ ...target, type: 'switch' }, signal)) === true
    },
    async selectMenu(path, signal, observation) {
      if (!latest || latest !== observation) return false
      latest = undefined
      return (await request({ type: 'menu', path }, signal)) === true
    },
    async perform(step, signal, observation) {
      // Each JSON reply is a distinct snapshot, even for unchanged ids.
      signal?.throwIfAborted()
      if (observation && observation !== latest) return false
      latest = undefined
      return (await request(step, signal)) === true
    },
    close,
  }
}

// A single request at a time keeps each PNG paired with its own capture.
export function macFrames(width: number, height: number) {
  function start(binary: string) {
    const child = spawn(binary, ['stream', String(width), String(height)], {
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    const lines = createInterface({ input: child.stdout })[
      Symbol.asyncIterator
    ]()
    const close = () => {
      if (current?.child === child) current = undefined
      child.kill('SIGKILL')
    }
    child.on('error', close)
    child.stdin.on('error', close)
    child.once('exit', () => {
      if (current?.child === child) current = undefined
    })
    return { child, lines, close }
  }
  let current: ReturnType<typeof start> | undefined
  let queue = Promise.resolve()
  let generation = 0
  return {
    capture(signal?: AbortSignal) {
      const version = generation
      const pending = queue.then(async () => {
        const binary = await getHelper(signal)
        signal?.throwIfAborted()
        if (version !== generation) throw new Error('Screen capture closed.')
        const stream = (current ??= start(binary))
        const timer = setTimeout(stream.close, 3000)
        signal?.addEventListener('abort', stream.close, { once: true })
        try {
          stream.child.stdin.write('frame\n')
          const line = await stream.lines.next()
          signal?.throwIfAborted()
          if (
            line.done ||
            current !== stream ||
            !line.value.startsWith('iVBORw0KGgo')
          )
            throw new Error('No screen frame available.')
          return Buffer.from(line.value, 'base64')
        } catch (error) {
          stream.close()
          throw error
        } finally {
          clearTimeout(timer)
          signal?.removeEventListener('abort', stream.close)
        }
      })
      queue = pending.then(
        () => {},
        () => {},
      )
      return pending
    },
    close() {
      generation++
      current?.close()
    },
  }
}
