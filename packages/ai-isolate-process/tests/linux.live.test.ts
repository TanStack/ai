import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import net from 'node:net'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { checkLinuxIsolation, countProcesses } from '../src/linux'
import { createProcessIsolateDriver } from '../src/index'
import type { ProcessIsolateDriver } from '../src/index'

// What the `linux` option gives you, checked against an executor that an attacker fully controls
// (fixtures/probe-executor.mjs). This runs only on Linux, in a process that can switch uids: CAP_SETUID, CAP_SETGID
// and CAP_KILL, with util-linux installed. Everywhere else the file is skipped.
//
//   Run it in a container, as an unprivileged user that has just those three capabilities. For example, with the
//   repository mounted at /work and its dependencies installed for Linux:
//
//     podman run --rm --init --cap-drop ALL --cap-add SETUID --cap-add SETGID --cap-add KILL --cap-add SETPCAP \
//       -v "$PWD":/work -w /work/packages/ai-isolate-process node:24 \
//       setpriv --reuid=1000 --regid=1000 --clear-groups --inh-caps=-all,+setuid,+setgid,+kill \
//         --ambient-caps=-all,+setuid,+setgid,+kill --bounding-set=-all,+setuid,+setgid,+kill --no-new-privs \
//         -- pnpm test:linux
//
// EXECUTOR_UID_BASE moves the range of executor uids (default 200000). EXECUTOR_FIREWALL=1 says the container blocks
// executors from connecting out, see the README.

const UID_BASE = Number(process.env.EXECUTOR_UID_BASE ?? 200000)
const UID_COUNT = 1000
const FIREWALL = process.env.EXECUTOR_FIREWALL === '1'
const executorPath = fileURLToPath(
  new URL('./fixtures/probe-executor.mjs', import.meta.url),
)

function canRun(): boolean {
  if (process.platform !== 'linux') return false
  try {
    checkLinuxIsolation({ uidBase: UID_BASE, uidCount: UID_COUNT })
  } catch {
    return false
  }
  if (
    !['setpriv', 'choom', 'prlimit', 'nice'].every(
      (tool) => spawnSync(tool, ['--version']).status === 0,
    )
  ) {
    return false
  }
  // The capabilities are not enough: a container whose user namespace does not map the uid range refuses
  // setresuid with EINVAL. Switch to the first and the last uid of the range once.
  return [UID_BASE, UID_BASE + UID_COUNT - 1].every(
    (uid) =>
      spawnSync('setpriv', [
        `--reuid=${uid}`,
        `--regid=${uid}`,
        '--clear-groups',
        '--',
        'true',
      ]).status === 0,
  )
}

const eventually = async (
  check: () => boolean,
  ms = 6000,
): Promise<boolean> => {
  for (const end = Date.now() + ms; Date.now() < end;) {
    if (check()) return true
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return check()
}

describe.skipIf(!canRun())('every executor runs under its own uid', () => {
  let driver: ProcessIsolateDriver
  let listener: net.Server
  let port = 0

  async function probe(spec: Record<string, unknown>, timeout = 15_000) {
    const context = await driver.createContext({ bindings: {}, timeout })
    try {
      return await context.execute(JSON.stringify(spec))
    } finally {
      await context.dispose()
    }
  }
  const valueOf = async (spec: Record<string, unknown>, timeout?: number) => {
    const result = await probe(spec, timeout)
    if (!result.success)
      throw new Error(`${result.error?.name}: ${result.error?.message}`)
    return result.value as Record<string, any>
  }

  beforeAll(async () => {
    driver = createProcessIsolateDriver({
      executorPath,
      execArgv: [], // no Node permission flags: the worst case
      engine: { module: 'probe' },
      poolSize: 0,
      maxConcurrent: 8,
      linux: { uidBase: UID_BASE, uidCount: UID_COUNT },
    })
    listener = net
      .createServer((socket) => socket.on('error', () => {}).end('hello'))
      .listen(0, '127.0.0.1')
    await new Promise((resolve) => listener.once('listening', resolve))
    port = (listener.address() as net.AddressInfo).port
  })
  afterAll(async () => {
    await driver.close()
    listener.close()
  })

  it('gives the executor a uid from the range, with no privileges', async () => {
    const seen = await valueOf({ probe: 'identity' })
    const [real, effective, saved] = seen.uid
    expect(real).toBeGreaterThanOrEqual(UID_BASE)
    expect(real).toBeLessThan(UID_BASE + UID_COUNT)
    expect([effective, saved]).toEqual([real, real]) // real, effective and saved: nothing to switch back to
    expect(seen.gid.every((gid: number) => gid === real)).toBe(true)
    expect(seen.groups).toBe('')
    for (const set of [seen.capInh, seen.capPrm, seen.capEff, seen.capAmb])
      expect(BigInt(`0x${set}`)).toBe(0n)
    expect(seen.noNewPrivs).toBe('1')
    expect(seen.cwd).toBe('/')
  })

  it('gives executors that run at the same time different uids', async () => {
    // The probe makes the four executors wait for each other, so they all run at the same time.
    const rendezvous = `uids-${process.pid}`
    const seen = await Promise.all(
      [1, 2, 3, 4].map(() =>
        valueOf({ probe: 'siblings', rendezvous, expected: 4 }),
      ),
    )
    expect(new Set(seen.map((s) => s.uid)).size).toBe(4)
    for (const one of seen) expect(one.count).toBe(3)
  })

  it('cannot become root or anyone else', async () => {
    const seen = await valueOf({ probe: 'escalate' })
    for (const attempt of Object.values(seen) as Array<{
      ok: boolean
      code: string
    }>) {
      expect(attempt).toEqual({ ok: false, code: 'EPERM' })
    }
  })

  it('cannot read, signal or open the host process', async () => {
    // The control: a child that shares the host's uid can reach all of it. That is what this option closes.
    const control = spawnSync(
      process.execPath,
      [
        '-e',
        `const fs = require('node:fs'); console.log(JSON.stringify([fs.readFileSync('/proc/${process.pid}/environ').length > 0, (process.kill(${process.pid}, 0), true)]))`,
      ],
      { encoding: 'utf8' },
    )
    expect(JSON.parse(control.stdout)).toEqual([true, true])

    const seen = await valueOf({ probe: 'host', hostPid: process.pid })
    expect(seen.environ).toEqual({ ok: false, code: 'EACCES' })
    expect(seen.mem.ok).toBe(false)
    expect(seen.fds).toEqual({ ok: false, code: 'EACCES' })
    expect(seen.signal0).toEqual({ ok: false, code: 'EPERM' })
    expect(seen.sigcont).toEqual({ ok: false, code: 'EPERM' })
  })

  it('cannot read, signal or open another executor that runs at the same time', async () => {
    const rendezvous = `siblings-${process.pid}`
    const both = await Promise.all([
      valueOf({ probe: 'siblings', rendezvous, expected: 2 }),
      valueOf({ probe: 'siblings', rendezvous, expected: 2 }),
    ])
    for (const seen of both) {
      expect(seen.count).toBe(1)
      const [other] = seen.reached
      expect(other.environ).toEqual({ ok: false, code: 'EACCES' })
      expect(other.mem.ok).toBe(false)
      expect(other.fds).toEqual({ ok: false, code: 'EACCES' })
      expect(other.signal0).toEqual({ ok: false, code: 'EPERM' })
      expect(other.sigcont).toEqual({ ok: false, code: 'EPERM' })
    }
  })

  it('leaves no process and no file behind for the next execution', async () => {
    const seen = await valueOf({
      probe: 'residue',
      marker: `process-isolate-${process.pid}`,
    })
    expect(await eventually(() => countProcesses(seen.uid) === 0)).toBe(true)
    expect(
      await eventually(() =>
        seen.files.every((file: string) => !existsSync(file)),
      ),
    ).toBe(true)
  })

  it('limits how many processes an executor can start, and cleans up after it', async () => {
    const seen = await valueOf({ probe: 'fork', count: 400 })
    expect(seen.started).toBeLessThan(200)
    expect(seen.failed).toBeGreaterThan(0)
    expect(await eventually(() => countProcesses(seen.uid) === 0)).toBe(true)
  })

  it(
    FIREWALL
      ? 'cannot connect to anything, as the container blocks its uids'
      : 'can connect out when the container does not block its uids',
    async () => {
      const code = (await valueOf({ probe: 'net', port })).valueOf()
      if (FIREWALL) expect(code).not.toBe('CONNECTED')
      else expect(code).toBe('CONNECTED')
    },
  )

  it('still runs a normal program after all of that', async () => {
    const real = createProcessIsolateDriver({
      poolSize: 0,
      linux: { uidBase: UID_BASE, uidCount: UID_COUNT },
    })
    try {
      const context = await real.createContext({
        bindings: {
          hello: {
            name: 'hello',
            description: '',
            inputSchema: {},
            execute: async () => 'world',
          },
        },
      })
      expect(await context.execute(`return await hello({})`)).toMatchObject({
        success: true,
        value: 'world',
      })
    } finally {
      await real.close()
    }
  })
})
