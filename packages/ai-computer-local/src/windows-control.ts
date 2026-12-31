/// <reference types="vite/client" />
import { spawn } from 'node:child_process'
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import source from './windows-control.cs?raw'
import type {
  ComputerControl,
  ControlAction,
  ControlSession,
  ScreenRegion,
} from '@tanstack/ai-computer-use'

export interface WindowsApplication {
  pid: number
  hwnd: number
  name: string
  frontmost: boolean
}

type Target = Pick<WindowsApplication, 'pid' | 'hwnd'> & { url?: string }
const roles = [
  'Button',
  'Hyperlink',
  'CheckBox',
  'RadioButton',
  'Edit',
] as const

function positive(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0
}

function validTarget({ pid, hwnd, url }: Target) {
  return (
    positive(pid) &&
    positive(hwnd) &&
    (url === undefined || (typeof url === 'string' && !!url.trim()))
  )
}

let helper: ReturnType<typeof compile> | undefined

const FOLDER_PREFIX = 'tanstack-uia-'
/** The file in a helper folder that holds the pid of the Node process that made it. */
const OWNER_FILE = 'owner.pid'

let warned = false

/** Tell once why the driver has no Windows controls. */
function warnUnavailable(reason: string) {
  if (warned) return
  warned = true
  console.warn(
    `@tanstack/ai-computer-local: the Windows control helper is not available, so the driver reads no controls. A screenshot of a display scaled over 100% shows only its top-left part. ${reason}`,
  )
}

function isRunning(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM: the process exists, but this user cannot signal it.
    return error instanceof Error && 'code' in error && error.code === 'EPERM'
  }
}

/** Remove the helper folders of Node processes that ended without cleanup. */
function removeStaleFolders(root: string) {
  let names: Array<string>
  try {
    names = readdirSync(root)
  } catch {
    return
  }
  for (const name of names) {
    if (!name.startsWith(FOLDER_PREFIX)) continue
    const dir = join(root, name)
    try {
      const owner = Number(readFileSync(join(dir, OWNER_FILE), 'utf8'))
      if (positive(owner) && isRunning(owner)) continue
    } catch {
      // No owner file: an older version made it, or another process is
      // making it now. Wait a minute before it counts as stale.
      try {
        if (Date.now() - statSync(dir).mtimeMs < 60_000) continue
      } catch {
        continue
      }
    }
    // A helper that still runs locks its file, and then the removal fails.
    // That folder is in use, so leave it.
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {}
  }
}

function compile() {
  const framework = join(
    process.env.SystemRoot ?? 'C:\\Windows',
    'Microsoft.NET',
    'Framework',
    'v4.0.30319',
  )
  const root = tmpdir()
  removeStaleFolders(root)
  const dir = mkdtempSync(join(root, FOLDER_PREFIX))
  const binary = join(dir, 'controls.exe')
  const file = join(dir, 'controls.cs')
  const children = new Set<ReturnType<typeof spawn>>()
  function cleanup() {
    for (const child of children) child.kill()
    // A killed helper can lock its file for a moment. Then the folder stays,
    // and the next start removes it.
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
    } catch {}
  }
  process.once('exit', cleanup)
  let compiler: ReturnType<typeof spawn> | undefined
  let cancelled = false
  let waiters = 0
  const ready = new Promise<void>((resolve, reject) => {
    writeFileSync(join(dir, OWNER_FILE), String(process.pid))
    writeFileSync(file, source)
    let output = ''
    compiler = spawn(
      join(framework, 'csc.exe'),
      [
        '/nologo',
        '/langversion:5',
        '/codepage:65001',
        '/reference:System.Web.Extensions.dll',
        ...['WindowsBase', 'UIAutomationClient', 'UIAutomationTypes'].map(
          (name) => '/reference:' + join(framework, 'WPF', name + '.dll'),
        ),
        '/out:' + binary,
        file,
      ],
      {
        cwd: dir,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 30000,
      },
    )
    children.add(compiler)
    // csc writes its errors to stdout.
    compiler.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      if (output.length < 4096) output += chunk
    })
    compiler.on('error', reject)
    compiler.once('close', (code) => {
      if (compiler) children.delete(compiler)
      compiler = undefined
      if (code === 0) return resolve()
      const error = output
        .split(/\r?\n/)
        .find((line) => line.includes('error'))
        ?.trim()
        .slice(0, 300)
      reject(
        new Error(
          `csc.exe exited with code ${code}.${error ? ' ' + error : ''}`,
        ),
      )
    })
  }).catch((error: unknown) => {
    if (helper?.ready === ready) helper = undefined
    process.removeListener('exit', cleanup)
    cleanup()
    if (!cancelled)
      warnUnavailable(
        `It did not compile: ${error instanceof Error ? error.message : String(error)}`,
      )
    throw error
  })
  async function wait(stopped: Promise<void>) {
    waiters++
    try {
      await Promise.race([ready, stopped])
    } finally {
      if (--waiters === 0 && compiler) {
        if (helper?.ready === ready) helper = undefined
        cancelled = true
        compiler.kill()
      }
    }
  }
  return { ready, binary, children, wait }
}

// A single pending reply prevents a late reply from authorizing another step.
function channel() {
  let closed = false
  let busy = false
  let child: ReturnType<typeof start> | undefined
  let pending: ((line?: string) => void) | undefined
  let buffer = ''

  function close() {
    if (closed) return
    closed = true
    child?.kill()
    pending?.()
    pending = undefined
  }

  function start({ binary, children }: ReturnType<typeof compile>) {
    const proc = spawn(binary, [], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    children.add(proc)
    proc.once('close', () => {
      children.delete(proc)
      close()
    })
    proc.on('error', (error) => {
      warnUnavailable(`It did not start: ${error.message}`)
      close()
    })
    proc.stdin.on('error', close)
    proc.stdout.on('error', close)
    proc.stdout.on('end', close)
    proc.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      buffer += chunk
      if (!pending || buffer.length > 8 * 1024 * 1024) return close()
      const newline = buffer.indexOf('\n')
      if (newline < 0) return
      if (newline !== buffer.length - 1) return close()
      pending(buffer)
      pending = undefined
      buffer = ''
    })
    return proc
  }

  async function request(
    message: object,
    signal?: AbortSignal,
    session?: Target & { readText: boolean },
  ) {
    if (signal?.aborted) close()
    signal?.throwIfAborted()
    if (busy) {
      close()
      throw new Error('Only one control request can run at a time.')
    }
    if (closed || process.platform !== 'win32') return
    busy = true
    signal?.addEventListener('abort', close, { once: true })
    let timer
    try {
      if (!child) {
        const build = (helper ??= compile())
        const stopped = new Promise<void>((resolve) => {
          pending = () => resolve()
        })
        await build.wait(stopped)
        pending = undefined
        if (closed) {
          signal?.throwIfAborted()
          return
        }
        child = start(build)
        if (session)
          child.stdin.write(
            JSON.stringify({ type: 'session', ...session }) + '\n',
          )
      }
      timer = setTimeout(close, 8000)
      const reply = new Promise<string | undefined>((resolve) => {
        pending = resolve
      })
      child.stdin.write(JSON.stringify(message) + '\n')
      const line = await reply
      if (line && !signal?.aborted && (!closed || !session)) {
        const result: unknown = JSON.parse(line)
        return result
      }
    } catch {
      close()
    } finally {
      if (!session) close()
      clearTimeout(timer)
      signal?.removeEventListener('abort', close)
      busy = false
    }
    signal?.throwIfAborted()
    return
  }
  return { request, close }
}

function isApplication(row: unknown): row is WindowsApplication {
  return (
    !!row &&
    typeof row === 'object' &&
    Object.keys(row).length === 4 &&
    'pid' in row &&
    positive(row.pid) &&
    'hwnd' in row &&
    positive(row.hwnd) &&
    'name' in row &&
    typeof row.name === 'string' &&
    'frontmost' in row &&
    typeof row.frontmost === 'boolean'
  )
}

/** Call `listWindowsApplications(signal)` to choose a visible window by process name. Cancellation rejects with the signal's reason. */
export async function listWindowsApplications(signal?: AbortSignal) {
  const reply = await channel().request({ type: 'applications' }, signal)
  return Array.isArray(reply) && reply.every(isApplication) ? reply : []
}

/** Whether the focused window is on the main display, which the driver captures. `undefined` when the helper cannot tell. */
export async function windowsFocusOnDisplay(signal?: AbortSignal) {
  const reply = await channel().request({ type: 'focus' }, signal)
  return typeof reply === 'boolean' ? reply : undefined
}

/**
 * The size of the main display in physical pixels. A process that is not DPI
 * aware, like Node, sees a smaller, scaled size when the display scale is over
 * 100%. `undefined` when the helper cannot tell.
 */
export async function windowsScreenSize(signal?: AbortSignal) {
  const reply = await channel().request({ type: 'screen' }, signal)
  if (
    !reply ||
    typeof reply !== 'object' ||
    Object.keys(reply).length !== 2 ||
    !('width' in reply) ||
    !('height' in reply)
  )
    return
  const { width, height } = reply
  return positive(width) && positive(height) ? { width, height } : undefined
}

/** The taskbar of the main screen in `display` coordinates, or `undefined` when the helper cannot read it. Its clock and badges change on their own. */
export async function windowsTaskbar(
  display: { width: number; height: number },
  signal?: AbortSignal,
): Promise<ScreenRegion | undefined> {
  const { width, height } = display
  if (!positive(width) || !positive(height)) return
  const reply = await channel().request(
    { type: 'taskbar', width, height },
    signal,
  )
  if (
    !reply ||
    typeof reply !== 'object' ||
    Object.keys(reply).length !== 4 ||
    !('x' in reply) ||
    !('y' in reply) ||
    !('width' in reply) ||
    !('height' in reply)
  )
    return
  const { x, y, width: w, height: h } = reply
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    !Number.isSafeInteger(x) ||
    !Number.isSafeInteger(y) ||
    x < 0 ||
    y < 0 ||
    !positive(w) ||
    !positive(h) ||
    x + w > width ||
    y + h > height
  )
    return
  return { x, y, width: w, height: h }
}

/** Pass a foreground window and `driver.display` to find one exact match without a click. Cancellation rejects with the signal's reason. */
export async function findWindowsControl({
  pid,
  hwnd,
  url,
  role,
  name,
  display,
  signal,
}: Target & {
  role: (typeof roles)[number]
  name: string
  display: { width: number; height: number }
  signal?: AbortSignal
}) {
  signal?.throwIfAborted()
  const { width, height } = display
  if (
    !validTarget({ pid, hwnd, url }) ||
    !roles.includes(role) ||
    typeof name !== 'string' ||
    !name.trim() ||
    !positive(width) ||
    !positive(height)
  )
    return
  const point = await channel().request(
    { type: 'find', pid, hwnd, url, role, name, width, height },
    signal,
  )
  if (!point || typeof point !== 'object' || !('x' in point) || !('y' in point))
    return
  const { x, y } = point
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    !Number.isSafeInteger(x) ||
    !Number.isSafeInteger(y) ||
    x < 0 ||
    x >= width ||
    y < 0 ||
    y >= height
  )
    return
  return { x, y }
}

function validControls(
  reply: unknown,
  readText: boolean,
): reply is Array<ComputerControl> {
  if (!Array.isArray(reply) || reply.length > 256) return false
  const seen = new Set<number>()
  return reply.every((row: unknown) => {
    if (
      !row ||
      typeof row !== 'object' ||
      !('id' in row) ||
      !positive(row.id) ||
      seen.has(row.id) ||
      !('name' in row) ||
      typeof row.name !== 'string' ||
      row.name.length > 512 ||
      !('focused' in row) ||
      typeof row.focused !== 'boolean' ||
      !('role' in row) ||
      !('actions' in row) ||
      !Array.isArray(row.actions)
    )
      return false
    seen.add(row.id)
    const { role, actions } = row
    const fieldCount = 5 + Number('value' in row) + Number('selected' in row)
    if (Object.keys(row).length !== fieldCount) return false
    if (
      'value' in row &&
      (!readText ||
        typeof row.value !== 'string' ||
        row.value.length > 16384 ||
        (role !== 'Edit' && role !== 'Text'))
    )
      return false
    if (role === 'CheckBox' || role === 'RadioButton') {
      if (!('selected' in row)) return false
      if (row.selected === null)
        return role === 'CheckBox' && actions.length === 0
      return (
        typeof row.selected === 'boolean' &&
        actions.every((a) => a === 'select')
      )
    }
    if ('selected' in row) return false
    switch (role) {
      case 'Text':
        return readText && actions.length === 0
      case 'Edit':
        return actions.every((a) => a === 'fill' || a === 'focus')
      case 'Button':
      case 'Hyperlink':
        return actions.every((a) => a === 'press')
      default:
        return false
    }
  })
}

/**
 * Pass `windowsControls({pid, hwnd})` to localComputer. The first observation pins the foreground window.
 * Set url for an exact document match. Set readText to include values and static text.
 * Close the session after use. Concurrent requests throw Error. Cancellation rejects with the signal's reason.
 */
export function windowsControls({
  pid,
  hwnd,
  url,
  readText = false,
}: Target & { readText?: boolean }) {
  const session = { pid, hwnd, url, readText }
  const { request, close } = channel()
  if (!validTarget(session) || typeof readText !== 'boolean') close()
  let latest: ReadonlyArray<ComputerControl> | undefined
  const controls: ControlSession = {
    async observe(signal) {
      latest = undefined
      const result = await request({ type: 'observe' }, signal, session)
      if (validControls(result, readText)) {
        latest = result
        return result
      }
      close()
      return undefined
    },
    async selectMenu(path, signal, observation) {
      if (!latest || latest !== observation) return false
      latest = undefined
      return (await request({ type: 'menu', path }, signal, session)) === true
    },
    async perform(step: ControlAction, signal, observation) {
      signal?.throwIfAborted()
      if (observation && observation !== latest) return false
      const { id, type } = step
      if (!latest || !positive(id)) close()
      latest = undefined
      let message
      switch (type) {
        case 'press':
        case 'focus':
          message = { id, type }
          break
        case 'select':
          if (typeof step.selected !== 'boolean') close()
          message = { id, type, selected: step.selected }
          break
        case 'fill':
          if (typeof step.text !== 'string' || step.text.length > 16384) close()
          message = { id, type, text: step.text }
          break
        case 'confirm':
        case 'insert':
        default:
          close()
          return false
      }
      const result = await request(message, signal, session)
      if (result !== true) close()
      return result === true
    },
    close,
  }
  return controls
}
