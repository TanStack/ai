import { createHash } from 'node:crypto'
import { Daytona, type DaytonaV2Client } from '@daytona/sdk'
import { ConflictError, DISABLED } from '@daytona/sdk/v2'
import { DAYTONA_CAPS, DaytonaHandle } from './handle'
import type {
  CreateSandboxFromSnapshotOptions,
  CreateSandboxOptions,
  LifecyclePolicyOptions,
  Sandbox,
  SandboxSecretAttachment,
} from '@daytona/sdk/v2'
import type {
  SandboxCapabilities,
  SandboxCreateInput,
  SandboxDestroyInput,
  SandboxHandle,
  SandboxProvider,
  SandboxRestoreInput,
  SandboxResumeInput,
} from '@tanstack/ai-sandbox'

export interface DaytonaSandboxConfig {
  /**
   * Daytona API key. Falls back to the `DAYTONA_API_KEY` env var (read by the
   * SDK) when omitted.
   */
  apiKey?: string
  /**
   * Daytona API URL override. SDK 2 reads `DAYTONA_V2_API_URL` (there is no
   * `apiUrl` field). Set only for the client constructor, then restored.
   */
  apiUrl?: string
  /** Region for created sandboxes (e.g. `eu`, `us`). Sent as `region` on create. */
  target?: string
  /** Snapshot to create the sandbox from (`daytona.createFromSnapshot`). */
  snapshot?: string
  /**
   * Code-toolbox language label for created sandboxes. Defaults to
   * `typescript`. One of `python`, `typescript`, `javascript`.
   */
  language?: string
  /**
   * Working directory inside the sandbox. The `/workspace` virtual root maps
   * here. Defaults to `/home/daytona/workspace`.
   */
  workdir?: string
  /**
   * Minutes of idle time before Daytona stops the sandbox. `0` turns auto-stop
   * off. Daytona defaults to 15 minutes when this is omitted.
   */
  autoStopInterval?: number
  /**
   * When true, Daytona deletes the sandbox as soon as it stops.
   */
  ephemeral?: boolean
}

const DEFAULT_WORKDIR = '/home/daytona/workspace'

/** POSIX single-quote escape for embedding a path in a shell command. */
function shQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

/**
 * Organization Secret names must match `^[a-zA-Z_][a-zA-Z0-9_-]*$`.
 * The value hash keeps two different values for the same env key from sharing one Secret.
 */
function daytonaOrgSecretName(envKey: string, value: string): string {
  const hash = createHash('sha256').update(value).digest('hex').slice(0, 12)
  const safe = envKey.replace(/[^a-zA-Z0-9_-]/g, '_')
  const body = /^[a-zA-Z_]/.test(safe) ? safe : `k_${safe}`
  return `tanstack_${body}_${hash}`
}

/** SDK 2 defines this on `Sandbox`, but `@daytona/sdk/v2` does not re-export it. */
const CODE_TOOLBOX_LANGUAGE_LABEL = 'code-toolbox-language'

const TOOLBOX_LANGUAGES = ['python', 'typescript', 'javascript'] as const

type ToolboxLanguage = (typeof TOOLBOX_LANGUAGES)[number]

function toolboxLanguage(language: string | undefined): ToolboxLanguage {
  const value = language ?? 'typescript'
  if (
    value === 'python' ||
    value === 'typescript' ||
    value === 'javascript'
  ) {
    return value
  }
  throw new Error(
    `Invalid ${CODE_TOOLBOX_LANGUAGE_LABEL}: ${value}. Supported languages: ${TOOLBOX_LANGUAGES.join(', ')}`,
  )
}

function isConflictError(error: unknown): boolean {
  return error instanceof ConflictError
}

/**
 * SDK 2 has no client `apiUrl`. It reads `DAYTONA_V2_API_URL` while the
 * client is constructed.
 */
function createDaytonaClient(config: DaytonaSandboxConfig): DaytonaV2Client {
  const previous = process.env.DAYTONA_V2_API_URL
  if (config.apiUrl !== undefined) {
    process.env.DAYTONA_V2_API_URL = config.apiUrl
  }
  try {
    const root = new Daytona(
      config.apiKey !== undefined ? { apiKey: config.apiKey } : {},
    )
    // `.v2` builds the client, which reads `DAYTONA_V2_API_URL` at that moment.
    return root.v2
  } finally {
    if (config.apiUrl !== undefined) {
      if (previous === undefined) delete process.env.DAYTONA_V2_API_URL
      else process.env.DAYTONA_V2_API_URL = previous
    }
  }
}

class DaytonaProvider implements SandboxProvider {
  readonly name = 'daytona'
  private readonly daytona: DaytonaV2Client

  constructor(private readonly config: DaytonaSandboxConfig) {
    this.daytona = createDaytonaClient(config)
  }

  capabilities(): SandboxCapabilities {
    return DAYTONA_CAPS
  }

  private get workdir(): string {
    return this.config.workdir ?? DEFAULT_WORKDIR
  }

  /**
   * A fresh Daytona sandbox has no workdir yet. Create it with the sandbox's
   * DEFAULT cwd (the home dir). `process.run` with a not-yet-existing `cwd`
   * fails inside the toolbox ("fork/exec …: no such file or directory"), so
   * we must NOT route this through the handle (which runs every command in
   * `workdir`). After this, every cwd-bound command works.
   */
  private async wrapCreated(
    sandbox: Sandbox,
    applyEnvSet: boolean,
    signal: AbortSignal | undefined,
  ): Promise<SandboxHandle> {
    // The SDK create takes no signal. A sandbox that comes after the abort has
    // no owner, so delete it instead of leaving it billed.
    const deleteIfAborted = async () => {
      if (!signal?.aborted) return
      await this.daytona.delete(sandbox).catch(() => undefined)
      signal.throwIfAborted()
    }
    await deleteIfAborted()
    await sandbox.process.run(`mkdir -p ${shQuote(this.workdir)}`)
    // The abort can also come while the workdir is made.
    await deleteIfAborted()
    return new DaytonaHandle({ sandbox, workdir: this.workdir, applyEnvSet })
  }

  /**
   * Minutes of idle time before stop. `0` clears the idle pair. Ephemeral
   * sandboxes delete on that idle interval instead of stopping (SDK 2 has no
   * delete-on-stop flag). Omitted interval with `ephemeral` uses Daytona's
   * old 15 minute default.
   */
  private lifecyclePolicy(): LifecyclePolicyOptions | undefined {
    const { autoStopInterval, ephemeral } = this.config
    if (autoStopInterval === undefined && ephemeral !== true) return undefined
    if (autoStopInterval === 0) return { idleExpirySeconds: DISABLED }
    const minutes = autoStopInterval ?? 15
    return {
      idleExpirySeconds: minutes * 60,
      onIdleTimeout: ephemeral === true ? 'delete' : 'stop',
    }
  }

  private secretAttachments(
    secrets: Record<string, string> | undefined,
  ): readonly SandboxSecretAttachment[] | undefined {
    if (secrets === undefined) return undefined
    return Object.entries(secrets).map(([env, name]) => ({ name, env }))
  }

  private createOptions(input: {
    id?: string
    policy?: SandboxCreateInput['policy']
    secrets?: Record<string, string>
  }): CreateSandboxOptions {
    const lifecyclePolicy = this.lifecyclePolicy()
    const secrets = this.secretAttachments(input.secrets)
    return {
      labels: {
        [CODE_TOOLBOX_LANGUAGE_LABEL]: toolboxLanguage(this.config.language),
      },
      ...(input.id !== undefined ? { name: input.id } : {}),
      ...(this.config.target !== undefined
        ? { region: this.config.target }
        : {}),
      ...(lifecyclePolicy !== undefined ? { lifecyclePolicy } : {}),
      ...(input.policy?.capabilities?.network === 'deny'
        ? { networkPolicy: { blockAll: true } }
        : {}),
      ...(secrets !== undefined ? { secrets } : {}),
    }
  }

  /**
   * `createFromSnapshot` does not take secrets or a network policy. Attach
   * them after the sandbox exists. `create` takes both on the request.
   */
  private async openSandbox(
    snapshot: string | undefined,
    options: CreateSandboxOptions,
  ): Promise<Sandbox> {
    if (snapshot === undefined) return this.daytona.create(options)
    const base: CreateSandboxFromSnapshotOptions = {
      ...(options.name !== undefined ? { name: options.name } : {}),
      ...(options.labels !== undefined ? { labels: options.labels } : {}),
      ...(options.lifecyclePolicy != null
        ? { lifecyclePolicy: options.lifecyclePolicy }
        : {}),
      ...(options.region !== undefined ? { region: options.region } : {}),
    }
    const sandbox = await this.daytona.createFromSnapshot(snapshot, base)
    if (options.networkPolicy != null) {
      const current = await sandbox.getNetworkPolicy()
      await sandbox.updateNetworkPolicy(options.networkPolicy, {
        ifMatch: current.etag,
      })
    }
    if (options.secrets !== undefined) {
      const current = await sandbox.getSecrets()
      await sandbox.replaceSecrets(options.secrets, { ifMatch: current.etag })
    }
    return sandbox
  }

  /**
   * Create-or-reuse organization Secrets and return env-var → secret-name.
   * Empty values are skipped. A 409 means this name (key + value hash) already
   * exists, so the mapping can reuse it.
   */
  private async ensureOrgSecrets(
    env?: Record<string, string>,
  ): Promise<Record<string, string> | undefined> {
    if (env === undefined) return undefined
    const secrets: Record<string, string> = {}
    for (const [key, value] of Object.entries(env)) {
      if (value === '') continue
      const name = daytonaOrgSecretName(key, value)
      try {
        await this.daytona.secrets.set(name, value, {
          allowedDomains: ['*'],
          description: 'TanStack AI workspace secret',
        })
      } catch (error) {
        if (!isConflictError(error)) throw error
      }
      secrets[key] = name
    }
    return Object.keys(secrets).length > 0 ? secrets : undefined
  }

  async create(input: SandboxCreateInput): Promise<SandboxHandle> {
    const secrets = await this.ensureOrgSecrets(input.env)
    const sandbox = await this.openSandbox(
      this.config.snapshot,
      this.createOptions({
        id: input.id,
        policy: input.policy,
        ...(secrets !== undefined ? { secrets } : {}),
      }),
    )
    // Workspace secrets live in Daytona OS env as placeholders. Do not overlay
    // plaintext via env.set (bootstrap and resume also call env.set).
    return this.wrapCreated(sandbox, secrets === undefined, input.signal)
  }

  async restoreSnapshot(input: SandboxRestoreInput): Promise<SandboxHandle> {
    const secrets = await this.ensureOrgSecrets(input.env)
    const sandbox = await this.openSandbox(
      input.snapshotId,
      this.createOptions({
        policy: input.policy,
        ...(secrets !== undefined ? { secrets } : {}),
      }),
    )
    return this.wrapCreated(sandbox, secrets === undefined, input.signal)
  }

  async resume(input: SandboxResumeInput): Promise<SandboxHandle | null> {
    try {
      const sandbox = await this.daytona.get(input.id)
      // Idle sandboxes auto-stop. get() still returns them, but exec fails
      // until they are started again.
      if (sandbox.state === 'stopped' || sandbox.state === 'paused') {
        await sandbox.start()
      }
      // Secrets mounted at create stay in the sandbox env as placeholders.
      // applyWorkspaceSecrets would otherwise overlay plaintext on spawn/exec.
      return new DaytonaHandle({
        sandbox,
        workdir: this.workdir,
        applyEnvSet: false,
      })
    } catch {
      // Gone / not found.
      return null
    }
  }

  async destroy(input: SandboxDestroyInput): Promise<void> {
    try {
      const sandbox = await this.daytona.get(input.id)
      await this.daytona.delete(sandbox)
    } catch {
      // Already deleted / gone.
    }
  }
}

/**
 * Daytona sandbox provider — runs harness adapters inside isolated Daytona
 * cloud sandboxes. Requires a Daytona API key (`config.apiKey` or the
 * `DAYTONA_API_KEY` env var).
 */
export function daytonaSandbox(
  config: DaytonaSandboxConfig = {},
): SandboxProvider {
  return new DaytonaProvider(config)
}
