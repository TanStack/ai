import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { posix } from 'node:path'
import { ReadableStream } from 'node:stream/web'
import type { ReadableStreamDefaultController } from 'node:stream/web'
import {
  UnsupportedCapabilityError,
  createExecBackedGit,
} from '@tanstack/ai-sandbox'
import { SmolError } from 'smolmachines'
import type { Machine } from 'smolmachines'
import type { SandboxCapabilities, SandboxHandle } from '@tanstack/ai-sandbox'

const root = '/workspace'
const provider = 'smolmachines'

export type SnapshotOperations = (
  machine: Machine,
  ...args: Parameters<NonNullable<SandboxHandle['snapshot']>>
) => ReturnType<NonNullable<SandboxHandle['snapshot']>>

function outputStream() {
  let controller!: ReadableStreamDefaultController<string>
  const readable = new ReadableStream<string>(
    {
      start(value) {
        controller = value
      },
    },
    {
      highWaterMark: 8 * 1024 * 1024,
      size: (chunk) => Buffer.byteLength(chunk ?? ''),
    },
  )
  return { readable, controller }
}

export function machineHandle(
  machine: Machine,
  capabilities: SandboxCapabilities,
  snapshot?: SnapshotOperations,
  env: Record<string, string> = {},
): SandboxHandle {
  const unsupported = (capability: string) =>
    new UnsupportedCapabilityError(provider, capability)
  const vars = { ...env }
  const abs = (path: string) => posix.resolve(root, path)

  const process: SandboxHandle['process'] = {
    exec: (command, options) =>
      machine.exec(['sh', '-c', command], {
        workdir: abs(options?.cwd ?? root),
        env: { ...vars, ...options?.env },
        signal: options?.signal,
      }),
    spawn: async (command, options) => {
      options?.signal?.throwIfAborted()
      const abort = new AbortController()
      const signal = options?.signal
        ? AbortSignal.any([abort.signal, options.signal])
        : abort.signal
      const stdout = outputStream()
      const stderr = outputStream()
      const wait = (async () => {
        try {
          let exitCode: number | undefined
          for await (const event of machine.execStream(['sh', '-c', command], {
            workdir: abs(options?.cwd ?? root),
            env: { ...vars, ...options?.env },
            signal,
          })) {
            if (event.kind === 'error') throw new Error(event.message)
            if (event.kind === 'exit') {
              exitCode = event.exitCode
            } else {
              const output = event.kind === 'stdout' ? stdout : stderr
              output.controller.enqueue(event.data)
              if ((output.controller.desiredSize ?? 0) < 0) {
                throw new Error(
                  `Smol Machines ${event.kind} exceeded its buffer limit`,
                )
              }
            }
          }
          if (exitCode === undefined)
            throw new Error(
              'Smol Machines closed the stream without an exit code',
            )
          stdout.controller.close()
          stderr.controller.close()
          return exitCode
        } catch (error) {
          stdout.controller.error(error)
          stderr.controller.error(error)
          throw error
        }
      })()
      // Consumers can start draining output before they call wait().
      void wait.catch(() => undefined)
      return {
        // The SDK stream has no guest PID. Cancellation uses its abort signal.
        pid: -1,
        stdout: {
          [Symbol.asyncIterator]: () =>
            stdout.readable.values({ preventCancel: true }),
        },
        stderr: {
          [Symbol.asyncIterator]: () =>
            stderr.readable.values({ preventCancel: true }),
        },
        stdin: {
          write: () => Promise.reject(unsupported('writableStdin')),
          end: () => Promise.reject(unsupported('writableStdin')),
        },
        wait: () => wait,
        kill: async () => {
          if (!capabilities.killableProcesses)
            throw unsupported('killableProcesses')
          abort.abort()
          await wait.catch(() => undefined)
        },
      }
    },
  }

  async function fsExec(argv: Array<string>, signal?: AbortSignal) {
    const result = await machine.exec(argv, { signal })
    result.assertSuccess()
    return result.stdout
  }

  async function read(path: string, signal?: AbortSignal): Promise<Buffer> {
    signal?.throwIfAborted()
    return machine.readFile(abs(path))
  }

  // SDK port updates replace the full mapping. Serialize calls on this handle.
  let publishing = Promise.resolve()
  return {
    id: machine.id,
    provider,
    workspaceRoot: root,
    capabilities,
    process,
    git: createExecBackedGit(process, root),
    env: {
      set: async (values) => {
        Object.assign(vars, values)
      },
    },
    fs: {
      read: async (path, options) =>
        (await read(path, options?.signal)).toString('utf8'),
      readBytes: (path, options) => read(path, options?.signal),
      write: async (path, data, options) => {
        const target = abs(path)
        await fsExec(
          ['mkdir', '-p', '--', posix.dirname(target)],
          options?.signal,
        )
        options?.signal?.throwIfAborted()
        await machine.writeFile(target, data)
      },
      list: async (path, options) => {
        const entries = await fsExec(
          [
            'find',
            '-H',
            abs(path),
            '-mindepth',
            '1',
            '-maxdepth',
            '1',
            '-printf',
            '%y%f\\0',
          ],
          options?.signal,
        )
        return entries
          .split('\0')
          .filter(Boolean)
          .map((entry) => ({
            name: entry.slice(1),
            path: posix.join(path, entry.slice(1)),
            type: entry[0] === 'd' ? 'dir' : 'file',
          }))
      },
      mkdir: async (path, options) => {
        await fsExec(['mkdir', '-p', '--', abs(path)], options?.signal)
      },
      remove: async (path, options) => {
        await fsExec(['rm', '-rf', '--', abs(path)], options?.signal)
      },
      rename: async (from, to, options) => {
        await fsExec(['mv', '-T', '--', abs(from), abs(to)], options?.signal)
      },
      exists: async (path, options) => {
        const result = await machine.exec(['test', '-e', abs(path)], {
          signal: options?.signal,
        })
        if (result.exitCode === 1) return false
        result.assertSuccess()
        return true
      },
    },
    ports: {
      connect(port, options) {
        const connected = publishing.then(async () => {
          options?.signal?.throwIfAborted()
          if (!capabilities.ports) throw unsupported('ports')
          if (!Number.isInteger(port) || port < 1 || port > 65535)
            throw new RangeError('Invalid TCP port')
          const ports = await machine.ports()
          if (
            !ports.some(
              (mapping) => mapping.guest === port && mapping.protocol === 'tcp',
            )
          ) {
            await machine.publish({ guest: port })
          }
          const endpoint = machine.endpoint(port)
          return { url: endpoint.httpUrl, headers: endpoint.headers }
        })
        publishing = connected.then(
          () => undefined,
          () => undefined,
        )
        return connected
      },
    },
    ...(snapshot && {
      snapshot: (label, options) => snapshot(machine, label, options),
    }),
    async fork(options) {
      options?.signal?.throwIfAborted()
      const child = await machine.branch(`tsai-${randomUUID()}`, {
        branchable: true,
      })
      if (options?.signal?.aborted) {
        await child.delete()
        options.signal.throwIfAborted()
      }
      return machineHandle(child, capabilities, snapshot, vars)
    },
    async destroy() {
      try {
        await machine.delete()
      } catch (error) {
        if (
          !(
            error instanceof SmolError &&
            (error.code === 'NOT_FOUND' || error.status === 404)
          )
        )
          throw error
      }
    },
  }
}
