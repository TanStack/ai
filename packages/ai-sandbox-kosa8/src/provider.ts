import { Kosa8Cloud } from '@kosa8/sdk/cloud'
import { DEFAULT_WORKDIR, KOSA8_CAPS, Kosa8Handle } from './handle'
import type { CloudSandbox } from '@kosa8/sdk/cloud'
import type {
  SandboxCapabilities,
  SandboxCreateInput,
  SandboxDeleteSnapshotInput,
  SandboxDestroyInput,
  SandboxHandle,
  SandboxProvider,
  SandboxRestoreInput,
  SandboxResumeInput,
} from '@tanstack/ai-sandbox'

export interface Kosa8SandboxConfig {
  /**
   * kosa8 Cloud API key (`k8_…`). Falls back to the `KOSA8_API_KEY` env var,
   * read by the SDK, when omitted.
   */
  apiKey?: string
  /** API endpoint. Falls back to `KOSA8_CLOUD_URL`, then https://api.kosa8.com. */
  baseUrl?: string
  /**
   * Template to create from, e.g. `base`, `node`, `python`, `universal`.
   * Defaults to the organization's default template.
   */
  template?: string
  /**
   * Size, e.g. `2x4` (2 vCPU / 4 GiB) or `4x8`. kosa8 resolves cpus and
   * memory from it. Defaults to the organization's default size.
   */
  size?: string
  /** Image to boot instead of the template's. */
  image?: string
  /** Run a Docker daemon inside the sandbox. */
  docker?: boolean
  /**
   * Working directory inside the sandbox. The `/workspace` virtual root maps
   * here, and `/workspace` is also where kosa8 itself puts a sandbox's files.
   */
  workdir?: string
  /**
   * Seconds of idleness before the sandbox is put to sleep, keeping its files
   * and memory. `0` disables. Defaults to the organization's setting (4 hours).
   * The next command wakes it, so sleep is not an end: `resume` still works.
   */
  sleepAfterS?: number
  /**
   * Seconds after start before the sandbox is deleted, as a safety net for
   * abandoned sandboxes. Omitted, a sandbox lives until `destroy()` or its
   * organization's own limit.
   */
  ttlS?: number
  /**
   * Egress policy. kosa8 enforces it on the host, outside the guest: `allow`
   * is a host allow-list, `presets` are named bundles such as `pypi` or `npm`,
   * and `internet: false` denies everything not allowed.
   */
  egress?: {
    internet?: boolean
    allow?: Array<string>
    deny?: Array<string>
    presets?: Array<string>
  }
  /** Region to create in, e.g. `us-ash1`. */
  region?: string
  /** Labels recorded on the sandbox, which kosa8's audit log carries. */
  labels?: Record<string, string>
}

/**
 * kosa8 Cloud sandbox provider.
 *
 * Each sandbox is a Cloud Hypervisor microVM on kosa8's own hosts, persistent
 * by default: `resume` reconnects to one left behind by an earlier run, waking
 * it when it has gone to sleep.
 *
 * ```ts
 * import { defineSandbox } from '@tanstack/ai-sandbox'
 * import { kosa8Sandbox } from '@tanstack/ai-sandbox-kosa8'
 *
 * const sandbox = defineSandbox(kosa8Sandbox({ template: 'node' }))
 * ```
 */
export function kosa8Sandbox(
  config: Kosa8SandboxConfig = {},
): SandboxProvider {
  const cloud = new Kosa8Cloud({
    apiKey: config.apiKey,
    baseUrl: config.baseUrl,
  })
  const workdir = config.workdir ?? DEFAULT_WORKDIR

  const handleFor = (
    sandbox: CloudSandbox,
    env?: Record<string, string>,
  ): SandboxHandle =>
    new Kosa8Handle({
      sandbox,
      workdir,
      env,
      forkOne: async (): Promise<SandboxHandle> => {
        const batch = await sandbox.fork(1)
        const child = batch[0]
        if (!child)
          throw new Error(
            `kosa8 fork of ${sandbox.id} produced no sandbox: ${
              batch.failed.map((f) => `${f.code}: ${f.message}`).join('; ') || 'no reason given'
            }`,
          )
        return handleFor(child, env)
      },
    })

  return {
    name: 'kosa8',
    capabilities: (): SandboxCapabilities => KOSA8_CAPS,

    create: async (input: SandboxCreateInput): Promise<SandboxHandle> => {
      const sandbox = await cloud.sandboxes.create({
        template: config.template,
        size: config.size,
        image: config.image,
        docker: config.docker,
        region: config.region,
        sleepAfterS: config.sleepAfterS,
        ttlS: config.ttlS,
        egress: config.egress,
        env: input.env,
        // kosa8 mints its own opaque id, so `input.id` cannot be honored as
        // the sandbox id. It is recorded as a label instead, which keeps it
        // greppable in the audit log and in `sandboxes.list({ labels })`.
        labels: input.id
          ? { ...config.labels, 'tanstack.instance': input.id }
          : config.labels,
        // Wait for the sandbox to be running: a sized create answers 202 and
        // the first exec would otherwise race the host.
        wait: true,
      })
      return handleFor(sandbox, input.env)
    },

    resume: async (input: SandboxResumeInput): Promise<SandboxHandle | null> => {
      let sandbox: CloudSandbox
      try {
        sandbox = await cloud.sandboxes.get(input.id)
      } catch (error) {
        if (isGone(error)) return null
        throw error
      }
      // `deleted`, `stopped` and `host_removed` are ends, not pauses: there is
      // nothing to reconnect to and the caller should create instead.
      if (['deleted', 'stopped', 'host_removed'].includes(sandbox.state))
        return null
      if (sandbox.state === 'sleeping') await sandbox.wake()
      return handleFor(sandbox)
    },

    restoreSnapshot: async (
      input: SandboxRestoreInput,
    ): Promise<SandboxHandle> => {
      const sandbox = await cloud.sandboxes.create({
        snapshot: input.snapshotId,
        size: config.size,
        region: config.region,
        sleepAfterS: config.sleepAfterS,
        ttlS: config.ttlS,
        egress: config.egress,
        labels: config.labels,
        wait: true,
      })
      return handleFor(sandbox)
    },

    deleteSnapshot: async (input: SandboxDeleteSnapshotInput): Promise<void> => {
      await cloud.snapshots.delete(input.snapshotId)
    },

    destroy: async (input: SandboxDestroyInput): Promise<void> => {
      try {
        const sandbox = await cloud.sandboxes.get(input.id)
        await sandbox.delete()
      } catch (error) {
        // Destroying one that is already gone is the caller's goal, not a fault.
        if (!isGone(error)) throw error
      }
    },
  }
}

/** Whether an SDK error means the sandbox is not there. */
function isGone(error: unknown): boolean {
  const status = (error as { status?: number } | undefined)?.status
  const name = (error as { name?: string } | undefined)?.name
  return status === 404 || name === 'Kosa8NotFoundError'
}
