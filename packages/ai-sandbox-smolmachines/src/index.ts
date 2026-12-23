import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { Machine, SmolError } from 'smolmachines'
import { machineHandle } from './handle'
import type { SnapshotOperations } from './handle'
import type {
  SandboxCapabilities,
  SandboxPolicy,
  SandboxProvider,
} from '@tanstack/ai-sandbox'
import type { ConnectOptions, NetworkPolicy, ResourceSpec } from 'smolmachines'

export type SmolMachinesSandboxConfig = {
  /** OCI image with a shell and standard Linux utilities. */
  image?: string
  resources?: Pick<
    ResourceSpec,
    'cpus' | 'memoryMb' | 'storageGb' | 'network' | 'allowHosts' | 'allowCidrs'
  >
} & (
  | { target?: 'local'; checkpointDir?: string }
  | {
      target: 'cloud'
      apiKey?: string
      baseUrl?: string
      checkpoints?: boolean
    }
)

function missing(error: unknown): boolean {
  return (
    error instanceof SmolError &&
    (error.code === 'NOT_FOUND' || error.status === 404)
  )
}

function machineName(id: string = randomUUID()): string {
  if (!/^[a-zA-Z0-9_-]{1,59}$/.test(id)) {
    throw new Error(
      'Smol Machines sandbox IDs must contain 1–59 letters, digits, underscores, or hyphens',
    )
  }
  return `tsai-${id}`
}

async function settle(machine: Machine, signal?: AbortSignal): Promise<void> {
  if (!signal?.aborted) return
  await machine.delete()
  signal.throwIfAborted()
}

/** Run a sandbox in a local microVM by default, or opt in to Smol Cloud. */
export function smolMachinesSandbox(
  config: SmolMachinesSandboxConfig = {},
): SandboxProvider {
  const cloud = config.target === 'cloud'
  const connection: ConnectOptions = cloud
    ? { target: 'cloud', apiKey: config.apiKey, baseUrl: config.baseUrl }
    : { target: 'local', waitForPorts: false }
  const checkpointDir =
    !cloud && config.checkpointDir ? resolve(config.checkpointDir) : undefined
  const snapshots = cloud
    ? config.checkpoints === true
    : checkpointDir !== undefined
  const {
    network = false,
    allowHosts,
    allowCidrs,
    ...resources
  } = config.resources ?? {}
  const networkEnabled = Boolean(
    allowHosts || allowCidrs
      ? allowHosts?.length || allowCidrs?.length
      : network,
  )
  if (checkpointDir && networkEnabled) {
    throw new Error(
      'Local Smol Machines checkpoints require guest networking to be disabled',
    )
  }
  const capabilities: SandboxCapabilities = {
    fs: true,
    exec: true,
    env: true,
    ports: cloud || networkEnabled,
    backgroundProcesses: true,
    writableStdin: false,
    killableProcesses: !cloud,
    snapshots,
    networkPolicy: true,
    durableFilesystem: true,
    fork: true,
  }

  function networkPolicy(policy?: SandboxPolicy): NetworkPolicy {
    const decision = policy?.capabilities?.network ?? policy?.default
    if (decision === 'deny' || decision === 'ask') return 'deny-all'
    if (allowHosts?.length || allowCidrs?.length)
      return { allowHosts, allowCidrs }
    if (allowHosts || allowCidrs) return 'deny-all'
    return network ? 'allow-all' : 'deny-all'
  }

  function checkpointPath(id: string): string {
    if (!checkpointDir) {
      // The cloud SDK uploads local paths passed to restoreCheckpoint().
      if (!/^[a-zA-Z0-9_-]+$/.test(id))
        throw new Error('Invalid Smol Cloud checkpoint ID')
      return id
    }
    if (!/^[0-9a-f-]{36}$/.test(id))
      throw new Error('Invalid Smol Machines checkpoint ID')
    return join(checkpointDir, `${id}.smolcheckpoint`)
  }

  const snapshot: SnapshotOperations | undefined = snapshots
    ? async (machine, label, options) => {
        options?.signal?.throwIfAborted()
        const id = randomUUID()
        if (checkpointDir)
          await mkdir(checkpointDir, { recursive: true, mode: 0o700 })
        const checkpoint = await machine.checkpoint(
          checkpointDir ? checkpointPath(id) : undefined,
        )
        return { id: checkpointDir ? id : checkpoint.id, label }
      }
    : undefined

  function handle(
    machine: Machine,
    ports: boolean,
    env?: Record<string, string>,
  ) {
    return machineHandle(machine, { ...capabilities, ports }, snapshot, env)
  }

  return {
    name: 'smolmachines',
    reuseFingerprint: (policy) =>
      JSON.stringify([connection.target, networkPolicy(policy)]),
    capabilities: () => capabilities,
    async create(input) {
      input.signal?.throwIfAborted()
      const policy = networkPolicy(input.policy)
      const machine = await Machine.create(
        {
          name: machineName(input.id),
          image: config.image ?? 'node:22-bookworm-slim',
          branchable: true,
          persistent: !cloud ? true : undefined,
          waitForPorts: false,
          resources: {
            ...resources,
            network: policy !== 'deny-all',
            ...(typeof policy === 'object' ? policy : {}),
            ...(!cloud && policy !== 'deny-all'
              ? { networkBackend: 'virtio-net' }
              : {}),
          },
        },
        connection,
      )
      await settle(machine, input.signal)
      return handle(machine, cloud || policy !== 'deny-all', input.env)
    },
    async resume({ id, signal }) {
      signal?.throwIfAborted()
      let machine: Machine
      try {
        machine = await Machine.open(id, connection)
      } catch (error) {
        if (missing(error)) return null
        throw error
      }
      const state = await machine.state()
      if (state === 'paused') await machine.resume({ waitUntilReady: !cloud })
      if (state === 'stopped' || state === 'created')
        await machine.start({ waitUntilReady: !cloud })
      if (cloud)
        machine = await Machine.connect(machine.id, {
          ...connection,
          waitForPorts: false,
        })
      signal?.throwIfAborted()
      // The local SDK does not expose network settings on an opened machine.
      // A device-backed interface distinguishes virtio networking from loopback.
      const ports =
        cloud ||
        (
          await machine.exec(
            [
              'sh',
              '-c',
              'for device in /sys/class/net/*/device; do [ ! -e "$device" ] || exit 0; done; exit 1',
            ],
            { signal },
          )
        ).exitCode === 0
      return handle(machine, ports)
    },
    ...(snapshots && {
      async restoreSnapshot(input) {
        input.signal?.throwIfAborted()
        const machine = await Machine.restoreCheckpoint(
          checkpointPath(input.snapshotId),
          machineName(),
          connection,
          cloud ? { networkPolicy: networkPolicy(input.policy) } : undefined,
        )
        await settle(machine, input.signal)
        return handle(machine, cloud, input.env)
      },
      async deleteSnapshot({ snapshotId, signal }) {
        signal?.throwIfAborted()
        try {
          await Machine.deleteCheckpoint(checkpointPath(snapshotId), connection)
        } catch (error) {
          if (!missing(error)) throw error
        }
      },
    }),
    async destroy({ id, signal }) {
      signal?.throwIfAborted()
      try {
        await Machine.delete(id, connection)
      } catch (error) {
        if (!missing(error)) throw error
      }
    },
  }
}
