// An executor that an attacker has taken over completely. It speaks the protocol, then misbehaves in the way the
// test asks. The tests start it through `executorPath`, so the host sees exactly what it would see from a real executor.
//
// argv[2] (the engine module) picks what it does before it is ready:
//   (anything else)    become ready, then do what the program text asks
//   exit-before-ready  write a line to stderr and exit with code 3
//   never-ready        stay silent
//   garbage-first      write bytes that are not JSON
//   null-first         write `null`
//   done-first         write a `done` message instead of `ready`
//   chatter-after-ready  become ready, then keep talking while idle
// argv[4] is the engine options as JSON. `{ "pidFile": path }` appends this process's pid to that file.
//
// After `ready`, the program text of the `run` message is JSON: `{ "do": "<what>", ...parameters }`.
import fs from 'node:fs'
import readline from 'node:readline'

const [, , mode = 'run', , optionsJson = ''] = process.argv
const options = optionsJson ? JSON.parse(optionsJson) : {}
if (options.pidFile) fs.appendFileSync(options.pidFile, `${process.pid}\n`)

const out = (text) => process.stdout.write(text)
const line = (value) => out(`${JSON.stringify(value)}\n`)
const done = (result) => line({ type: 'done', result })
const pending = new Map()
let nextId = 0
const call = (name, args) =>
  new Promise((resolve) => {
    const id = nextId++
    pending.set(id, resolve)
    line({ type: 'call', id, name, args })
  })
const ok = (value, extra = {}) =>
  done({ success: true, value, logs: [], ...extra })
let input

if (mode === 'exit-before-ready') {
  process.stderr.write('boom: the engine could not be loaded\n', () =>
    process.exit(3),
  )
} else if (mode === 'never-ready') {
  setInterval(() => {}, 1000)
} else if (mode === 'garbage-first') {
  out('this is not json\n')
  setInterval(() => {}, 1000)
} else if (mode === 'null-first') {
  out('null\n')
  setInterval(() => {}, 1000)
} else if (mode === 'done-first') {
  ok('too early')
  setInterval(() => {}, 1000)
} else {
  line({ type: 'ready' })
  if (mode === 'chatter-after-ready')
    setTimeout(() => line({ type: 'ready' }), 20)
  input = readline.createInterface({ input: process.stdin })
  input.on('line', async (text) => {
    const message = JSON.parse(text)
    if (message.type === 'result') return pending.get(message.id)?.(message)
    if (message.type !== 'run') return
    const program = JSON.parse(message.code)
    await attack(program, message)
  })
}

async function attack(program, run) {
  switch (program.do) {
    case 'ok':
      return ok(program.value ?? 'fine')
    case 'pid':
      return ok(process.pid)
    case 'echo-run':
      return ok(run)
    case 'null':
      return out('null\n')
    case 'string':
      return out('"hello"\n')
    case 'array':
      return out('[]\n')
    case 'number':
      return out('5\n')
    case 'garbage':
      return out('\u0000\u0001 not json {{{\n')
    case 'empty-line':
      return out('\n')
    case 'unknown-type':
      return line({ type: 'exec', code: 'anything' })
    case 'ready-again':
      return line({ type: 'ready' })
    case 'bad-call':
      return line({ type: 'call', id: 'one', name: 5 })
    case 'call-without-name':
      return line({ type: 'call', id: 1 })
    case 'call-float-id':
      return line({ type: 'call', id: 1.5, name: 'ping' })
    case 'bad-result':
      return line({ type: 'done', result: 5 })
    case 'bad-result-flag':
      return line({ type: 'done', result: { success: 'yes' } })
    case 'bad-error-fields':
      return done({
        success: false,
        error: { name: { x: 1 }, message: 42, stack: [], code: {} },
        logs: 'not an array',
      })
    case 'huge-error':
      return done({
        success: false,
        error: {
          name: 'E'.repeat(1_000_000),
          message: 'm'.repeat(5_000_000),
          stack: 's'.repeat(5_000_000),
        },
        logs: [],
      })
    case 'huge-logs':
      return ok(1, {
        logs: Array.from({ length: 200 }, () => 'x'.repeat(100_000)),
      })
    case 'many-logs':
      return ok(1, {
        logs: Array.from({ length: 300_000 }, (_, i) => `line ${i}`),
      })
    case 'huge-line': // a message that never ends
      for (let i = 0; i < 80; i++) out('x'.repeat(1024 * 1024))
      return setInterval(() => {}, 1000)
    case 'big-message': {
      // valid JSON, just over the limit
      const big = JSON.stringify({
        type: 'done',
        result: {
          success: true,
          value: 'y'.repeat(33 * 1024 * 1024),
          logs: [],
        },
      })
      return out(`${big}\n`)
    }
    case 'flood': // more messages than any run may send
      for (let i = 0; i < 200_000; i++)
        out(`{"type":"call","id":${i},"name":"ping","args":null}\n`)
      return setInterval(() => {}, 1000)
    case 'stderr-flood':
      for (let i = 0; i < 200; i++)
        process.stderr.write('e'.repeat(1024 * 1024))
      return ok('survived')
    case 'call': {
      const answer = await call(program.name, program.args ?? null)
      return ok(answer)
    }
    case 'calls': // many sequential calls
      for (let i = 0; i < program.count; i++) await call('ping', i)
      return ok('all answered')
    case 'stop-reading': // ask for many results, then never read them
      input.pause()
      for (let i = 0; i < program.count; i++)
        line({ type: 'call', id: i, name: 'ping', args: i })
      return setInterval(() => {}, 1000)
    case 'call-parallel': {
      const answers = await Promise.all(
        Array.from({ length: program.count }, (_, i) => call('ping', i)),
      )
      return ok(answers.map((a) => a.value))
    }
    case 'done-twice':
      ok(1)
      return ok(2)
    case 'call-after-done':
      ok(1)
      return line({ type: 'call', id: 99, name: 'ping', args: null })
    case 'crash':
      return process.abort()
    case 'exit-silently':
      return process.exit(0)
    case 'heap-oom': {
      // run it with a small --max-old-space-size
      const keep = []
      for (;;) keep.push('x'.repeat(1e6) + keep.length)
    }
    case 'silent':
      return setInterval(() => {}, 1000)
    case 'spin':
      for (;;);
    case 'partial-line': // half a message, then silence
      out('{"type":"done","result":{"succ')
      return setInterval(() => {}, 1000)
    case 'sandbox': {
      // What the default Node flags leave this process able to do.
      const attempt = (fn) => {
        try {
          return { ok: true, value: fn() }
        } catch (error) {
          return { ok: false, code: error?.code ?? String(error) }
        }
      }
      const { execSync } = await import('node:child_process')
      const net = await import('node:net')
      const netBlocked = await new Promise((resolve) => {
        try {
          const socket = net.connect({ host: '127.0.0.1', port: 9 })
          socket.on('error', (error) => resolve(error.code))
          socket.on('connect', () => {
            socket.destroy()
            resolve('CONNECTED')
          })
        } catch (error) {
          resolve(error.code ?? String(error))
        }
      })
      return ok({
        envKeys: Object.keys(process.env),
        cwd: process.cwd(),
        readOwnFile: attempt(
          () => fs.readFileSync(process.argv[1], 'utf8').length,
        ).ok,
        // A file the test made, outside what the executor may read.
        readOther: attempt(() => fs.readFileSync(program.file, 'utf8')),
        write: attempt(() =>
          fs.writeFileSync('/tmp/process-isolate-probe', 'x'),
        ),
        spawn: attempt(() => execSync('id')),
        netCode: netBlocked,
        heapLimitMb:
          (await import('node:v8')).getHeapStatistics().heap_size_limit /
          1048576,
      })
    }
    default:
      return ok(`unknown program ${program.do}`)
  }
}
