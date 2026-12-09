/**
 * Provider and handle tests against a mocked global `fetch`. The cases that
 * matter most: create sends the documented REST body (app, timeout in
 * seconds, env, the deterministic key as a tag, block_network on a deny
 * policy), a 404 on resume reads as `null` (so `ensure()` re-creates) while
 * any other error surfaces, and destroy treats an already-ended sandbox as
 * success.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  FLOO_CAPS,
  FlooHandle,
  FlooSandboxClient,
  INSTANCE_KEY_TAG,
  flooSandbox,
} from '../src/index'

interface RecordedCall {
  url: string
  method: string
  body: Record<string, unknown>
  headers: Record<string, string>
}

const calls: Array<RecordedCall> = []
let execResult: Record<string, unknown> = {
  exit_code: 0,
  stdout: '',
  stderr: '',
  timed_out: false,
  truncated: false,
}
let failWith: { status: number; body: string } | null = null

function jsonResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  }
}

const fetchMock = vi.fn(
  async (url: string, init: RequestInit & { headers?: Record<string, string> }) => {
    const body = init.body ? JSON.parse(String(init.body)) : {}
    calls.push({
      url,
      method: init.method ?? 'GET',
      body,
      headers: init.headers ?? {},
    })
    if (failWith) return jsonResponse(failWith.status, failWith.body)
    if (url.endsWith('/orgs/sandboxes')) {
      return jsonResponse(201, { id: 'sbx_123', app_name: 'tanstack-ai' })
    }
    if (url.includes('/exec')) return jsonResponse(200, execResult)
    if (url.includes('/terminate')) return jsonResponse(200, {})
    if (url.includes('/files/content')) return jsonResponse(200, {})
    return jsonResponse(404, 'not found')
  },
)

beforeEach(() => {
  calls.length = 0
  failWith = null
  execResult = {
    exit_code: 0,
    stdout: '',
    stderr: '',
    timed_out: false,
    truncated: false,
  }
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('flooSandbox create', () => {
  it('posts app, timeout in seconds, env and the key as a tag, with the Bearer key', async () => {
    const handle = await flooSandbox({ apiKey: 'floo_k' }).create({
      id: 'thread-1',
      env: { A: 'b' },
    })
    expect(handle.id).toBe('sbx_123')
    expect(handle.provider).toBe('floo')
    expect(handle.workspaceRoot).toBe('/home/user/workspace')
    const create = calls.find((c) => c.url.endsWith('/orgs/sandboxes'))!
    expect(create.method).toBe('POST')
    expect(create.body).toEqual({
      app: 'tanstack-ai',
      timeout: 600,
      env: { A: 'b' },
      tags: { [INSTANCE_KEY_TAG]: 'thread-1' },
    })
    expect(create.headers.Authorization).toBe('Bearer floo_k')
    // The workdir is created before any cwd-bound command runs.
    const execs = calls.filter((c) => c.url.includes('/exec'))
    expect(execs[0]?.body.command).toEqual([
      'sh',
      '-c',
      "mkdir -p -- '/home/user/workspace'",
    ])
  })

  it('maps a deny network policy onto block_network: true', async () => {
    await flooSandbox({ apiKey: 'k' }).create({
      policy: { capabilities: { network: 'deny' } },
    })
    const create = calls.find((c) => c.url.endsWith('/orgs/sandboxes'))!
    expect(create.body.block_network).toBe(true)
  })

  it('throws when no API key is configured', () => {
    const savedKey = process.env.FLOO_KEY
    const savedApiKey = process.env.FLOO_API_KEY
    delete process.env.FLOO_KEY
    delete process.env.FLOO_API_KEY
    try {
      expect(() => flooSandbox()).toThrow(/FLOO_KEY/)
    } finally {
      if (savedKey !== undefined) process.env.FLOO_KEY = savedKey
      if (savedApiKey !== undefined) process.env.FLOO_API_KEY = savedApiKey
    }
  })
})

describe('flooSandbox resume and destroy', () => {
  it('resumes a live sandbox by probing it with exec', async () => {
    const handle = await flooSandbox({ apiKey: 'k' }).resume({ id: 'sbx_9' })
    expect(handle?.id).toBe('sbx_9')
  })

  it('returns null for an ended sandbox (404)', async () => {
    failWith = { status: 404, body: 'gone' }
    expect(await flooSandbox({ apiKey: 'k' }).resume({ id: 'gone' })).toBeNull()
  })

  it('rethrows anything that is not a not-found error', async () => {
    failWith = { status: 401, body: 'Invalid API key' }
    await expect(
      flooSandbox({ apiKey: 'k' }).resume({ id: 'sbx_9' }),
    ).rejects.toThrow('Invalid API key')
  })

  it('terminates by id and treats an already-ended sandbox as success', async () => {
    await flooSandbox({ apiKey: 'k' }).destroy({ id: 'sbx_1' })
    expect(
      calls.some((c) => c.url.endsWith('/orgs/sandboxes/sbx_1/terminate')),
    ).toBe(true)
    failWith = { status: 404, body: 'gone' }
    await expect(
      flooSandbox({ apiKey: 'k' }).destroy({ id: 'gone' }),
    ).resolves.toBeUndefined()
  })
})

describe('FlooHandle', () => {
  function handle() {
    return new FlooHandle({
      client: new FlooSandboxClient({ apiKey: 'k' }),
      sandboxId: 'sbx_1',
      workdir: '/home/user/workspace',
    })
  }

  it('maps exec results and passes env in argv, never in the command string', async () => {
    execResult = { ...execResult, stdout: 'hi', exit_code: 3 }
    const result = await handle().process.exec('echo hi', {
      env: { GREETING: 'hi' },
    })
    expect(result).toEqual({ stdout: 'hi', stderr: '', exitCode: 3 })
    const exec = calls.find((c) => c.url.includes('/exec'))!
    expect(exec.body.command).toEqual([
      'env',
      'GREETING=hi',
      'sh',
      '-c',
      'echo hi',
    ])
    expect(exec.body.workdir).toBe('/home/user/workspace')
  })

  it('writes text files through the files endpoint under the workdir', async () => {
    await handle().fs.write('/workspace/hello.txt', 'hello from floo')
    const put = calls.find((c) => c.url.includes('/files/content'))!
    expect(put.method).toBe('PUT')
    expect(put.url).toContain(
      `path=${encodeURIComponent('/home/user/workspace/hello.txt')}`,
    )
    expect(put.body).toEqual({ content: 'hello from floo', encoding: 'utf-8' })
  })

  it('reads files through exec and maps /workspace onto the workdir', async () => {
    execResult = { ...execResult, stdout: 'file text' }
    expect(await handle().fs.read('/workspace/a.txt')).toBe('file text')
    const exec = calls.find((c) => c.url.includes('/exec'))!
    expect(exec.body.command).toEqual([
      'sh',
      '-c',
      "cat -- '/home/user/workspace/a.txt'",
    ])
  })

  it('reports honest capabilities: no ports, spawn, snapshots or fork', () => {
    expect(FLOO_CAPS).toMatchObject({
      fs: true,
      exec: true,
      env: true,
      ports: false,
      backgroundProcesses: false,
      writableStdin: false,
      killableProcesses: false,
      snapshots: false,
      networkPolicy: true,
      durableFilesystem: true,
      fork: false,
    })
    const provider = flooSandbox({ apiKey: 'k' })
    expect(provider.name).toBe('floo')
    expect(provider.capabilities()).toBe(FLOO_CAPS)
    expect(provider.restoreSnapshot).toBeUndefined()
  })

  it('rejects ports.connect and spawn as unsupported', async () => {
    const h = handle()
    await expect(h.ports.connect(3000)).rejects.toThrow(/public ports/)
    await expect(h.process.spawn('sleep 1')).rejects.toThrow(
      /background processes/,
    )
  })
})
