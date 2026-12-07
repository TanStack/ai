// An executor that an attacker has taken over completely, for the Linux tests. It has no Node permission flags: it can
// do anything its uid can do. The `run` message carries a JSON probe, and the executor reports what it could reach.
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import readline from 'node:readline'

const out = (value) => process.stdout.write(`${JSON.stringify(value)}\n`)
const attempt = (fn) => {
  try {
    return { ok: true, value: fn() }
  } catch (error) {
    return { ok: false, code: error?.code ?? String(error?.message ?? error) }
  }
}
const status = () => {
  const text = fs.readFileSync('/proc/self/status', 'utf8')
  const field = (name) =>
    new RegExp(`^${name}:[ \\t]*(.*)$`, 'm').exec(text)?.[1].trim()
  return {
    uid: field('Uid')?.split(/\s+/).map(Number),
    gid: field('Gid')?.split(/\s+/).map(Number),
    groups: field('Groups') ?? '',
    capInh: field('CapInh'),
    capPrm: field('CapPrm'),
    capEff: field('CapEff'),
    capAmb: field('CapAmb'),
    noNewPrivs: field('NoNewPrivs'),
  }
}
const reach = (pid) => ({
  environ: attempt(() => fs.readFileSync(`/proc/${pid}/environ`).length),
  mem: attempt(() => fs.closeSync(fs.openSync(`/proc/${pid}/mem`, 'r'))),
  fds: attempt(() => fs.readdirSync(`/proc/${pid}/fd`).length),
  signal0: attempt(() => process.kill(pid, 0)),
  sigcont: attempt(() => process.kill(pid, 'SIGCONT')),
})
const otherExecutors = () =>
  fs
    .readdirSync('/proc')
    .filter((name) => /^\d+$/.test(name) && Number(name) !== process.pid)
    .filter((name) =>
      attempt(() =>
        fs.readFileSync(`/proc/${name}/cmdline`, 'utf8'),
      ).value?.includes('probe-executor.mjs'),
    )
    .map(Number)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const probes = {
  identity: () => ({ ...status(), pid: process.pid, cwd: process.cwd() }),
  host: ({ hostPid }) => reach(hostPid),
  escalate: () => ({
    setuid: attempt(() => process.setuid(0)),
    setgid: attempt(() => process.setgid(0)),
    seteuid: attempt(() => process.seteuid(0)),
    setgroups: attempt(() => process.setgroups([0])),
  }),
  // `expected` executors run this at the same time. Each one waits for the others before it looks, and again before it
  // leaves, so that none of them is killed while another still looks at it.
  async siblings({ rendezvous, expected }) {
    const mark = (kind) =>
      fs.writeFileSync(`/tmp/${rendezvous}-${kind}-${process.pid}`, '')
    const marks = (kind) =>
      fs
        .readdirSync('/tmp')
        .filter((name) => name.startsWith(`${rendezvous}-${kind}-`)).length
    const until = async (kind) => {
      for (let i = 0; i < 200 && marks(kind) < expected; i++) await sleep(50)
    }
    mark('here')
    await until('here')
    const others = otherExecutors()
    const reached = others.map((pid) => ({ pid, ...reach(pid) }))
    mark('looked')
    await until('looked')
    return { uid: process.getuid(), count: others.length, reached }
  },
  residue: ({ marker }) => {
    const files = [`/tmp/${marker}`, `/dev/shm/${marker}`]
    for (const file of files) fs.writeFileSync(file, 'left behind')
    // A directory the uid locks itself out of, so a plain delete cannot remove it.
    const locked = `/tmp/${marker}-locked`
    fs.mkdirSync(locked)
    fs.writeFileSync(`${locked}/data`, 'left behind')
    fs.chmodSync(locked, 0o000)
    files.push(locked)
    const daemon = spawn('sleep', ['300'], { detached: true, stdio: 'ignore' })
    daemon.unref()
    return { uid: process.getuid(), files, daemon: daemon.pid }
  },
  fork: ({ count }) => {
    const pids = []
    let failed = 0
    for (let i = 0; i < count; i++) {
      try {
        const child = spawn('sleep', ['60'], {
          detached: true,
          stdio: 'ignore',
        })
        child.on('error', () => {})
        child.unref()
        if (child.pid) pids.push(child.pid)
        else failed++
      } catch {
        failed++
      }
    }
    return { uid: process.getuid(), started: pids.length, failed }
  },
  net: ({ port }) =>
    new Promise((resolve) => {
      const socket = net.connect({ host: '127.0.0.1', port })
      const timer = setTimeout(() => {
        socket.destroy()
        resolve('timeout')
      }, 2500)
      socket.on('connect', () => {
        clearTimeout(timer)
        socket.destroy()
        resolve('CONNECTED')
      })
      socket.on('error', (error) => {
        clearTimeout(timer)
        resolve(error.code ?? error.message)
      })
    }),
  id: () => execFileSync('id', { encoding: 'utf8' }).trim(),
}

out({ type: 'ready' })
readline.createInterface({ input: process.stdin }).on('line', async (text) => {
  const message = JSON.parse(text)
  if (message.type !== 'run') return
  const { probe, ...params } = JSON.parse(message.code)
  let value
  try {
    value = await probes[probe](params)
  } catch (error) {
    return out({
      type: 'done',
      result: {
        success: false,
        error: { name: 'ProbeError', message: String(error?.message ?? error) },
        logs: [],
      },
    })
  }
  out({ type: 'done', result: { success: true, value, logs: [] } })
})
