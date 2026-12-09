import { FlooApiError, FlooSandboxClient } from './client'
import { DEFAULT_WORKDIR, FLOO_CAPS, FlooHandle } from './handle'
import type {
  SandboxCapabilities,
  SandboxCreateInput,
  SandboxDestroyInput,
  SandboxHandle,
  SandboxProvider,
  SandboxResumeInput,
} from '@tanstack/ai-sandbox'

export interface FlooSandboxConfig {
  /**
   * Floo API key. Falls back to the `FLOO_KEY` env var, then `FLOO_API_KEY`
   * (the name the floo-sandbox Python SDK uses).
   */
  apiKey?: string
  /**
   * API base URL, including the `/v1` prefix. Defaults to
   * `https://api.getfloo.com/v1`.
   */
  apiUrl?: string
  /** Org id, sent as the `X-Floo-Org-Id` header when set. */
  orgId?: string
  /**
   * Name of the app in the key's org that sandboxes belong to. Floo creates
   * the app if the org has none by that name. Defaults to `tanstack-ai`.
   */
  app?: string
  /**
   * Sandbox lifetime in milliseconds. Floo takes it in seconds (default
   * 600, at most 24 h). Defaults to 10 minutes, matching the API default.
   */
  timeoutMs?: number
  /**
   * Working directory inside the sandbox. The `/workspace` virtual root
   * maps here. Defaults to `/home/user/workspace`.
   */
  workdir?: string
  /** Extra tags attached to every created sandbox (visible when listing). */
  tags?: Record<string, string>
}

const DEFAULT_TIMEOUT_MS = 600_000
const DEFAULT_APP = 'tanstack-ai'

/** Tag key carrying the deterministic id `ensure()` passes to `create`. */
export const INSTANCE_KEY_TAG = 'tanstack-ai-key'

class FlooProvider implements SandboxProvider {
  readonly name = 'floo'

  private readonly client: FlooSandboxClient
  private readonly config: FlooSandboxConfig

  constructor(config: FlooSandboxConfig) {
    this.config = config
    this.client = new FlooSandboxClient({
      ...(config.apiKey !== undefined ? { apiKey: config.apiKey } : {}),
      ...(config.apiUrl !== undefined ? { apiUrl: config.apiUrl } : {}),
      ...(config.orgId !== undefined ? { orgId: config.orgId } : {}),
    })
  }

  capabilities(): SandboxCapabilities {
    return FLOO_CAPS
  }

  private get workdir(): string {
    return this.config.workdir ?? DEFAULT_WORKDIR
  }

  private get timeoutMs(): number {
    return this.config.timeoutMs ?? DEFAULT_TIMEOUT_MS
  }

  private handle(sandboxId: string): FlooHandle {
    return new FlooHandle({
      client: this.client,
      sandboxId,
      workdir: this.workdir,
    })
  }

  async create(input: SandboxCreateInput): Promise<SandboxHandle> {
    input.signal?.throwIfAborted()
    const created = await this.client.createSandbox(
      {
        app: this.config.app ?? DEFAULT_APP,
        // Floo takes the lifetime in seconds.
        timeout: Math.ceil(this.timeoutMs / 1000),
        ...(input.env !== undefined && Object.keys(input.env).length > 0
          ? { env: input.env }
          : {}),
        // Floo mints its own sandbox id, so the deterministic key rides
        // along as a tag: sandboxes can be listed by tag to find it again.
        ...(input.id !== undefined || this.config.tags !== undefined
          ? {
              tags: {
                ...this.config.tags,
                ...(input.id !== undefined
                  ? { [INSTANCE_KEY_TAG]: input.id }
                  : {}),
              },
            }
          : {}),
        // The contract's network gate is coarse (allow/ask/deny): only an
        // explicit deny maps, onto Floo's `block_network` switch.
        ...(input.policy?.capabilities?.network === 'deny'
          ? { block_network: true }
          : {}),
      },
      input.signal,
    )
    const handle = this.handle(created.id)
    try {
      // A fresh sandbox has no workdir yet, and every handle command runs
      // in it. Any failure, or an abort that landed meanwhile, ends the
      // sandbox so it cannot leak.
      const mkdir = await handle.process.exec(
        `mkdir -p -- '${this.workdir.replace(/'/g, `'\\''`)}'`,
        input.signal !== undefined ? { signal: input.signal } : undefined,
      )
      if (mkdir.exitCode !== 0) {
        throw new Error(
          `floo: could not create the workdir ${this.workdir}: ${mkdir.stderr.trim()}`,
        )
      }
    } catch (error) {
      await handle.destroy().catch(() => undefined)
      throw error
    }
    if (input.signal?.aborted === true) {
      await handle.destroy().catch(() => undefined)
      input.signal.throwIfAborted()
    }
    return handle
  }

  async resume(input: SandboxResumeInput): Promise<SandboxHandle | null> {
    input.signal?.throwIfAborted()
    const handle = this.handle(input.id)
    try {
      // There is no get-sandbox endpoint in the REST API; a trivial exec
      // probes the id. A live sandbox answers it, an ended one 404s.
      const probe = await handle.process.exec(
        'true',
        input.signal !== undefined ? { signal: input.signal } : undefined,
      )
      if (probe.exitCode !== 0) return null
      return handle
    } catch (error) {
      // Ended or expired sandboxes are gone; anything else (auth,
      // transport) must surface so `ensure()` does not silently create a
      // duplicate.
      if (error instanceof FlooApiError && error.isNotFound) return null
      throw error
    }
  }

  async destroy(input: SandboxDestroyInput): Promise<void> {
    input.signal?.throwIfAborted()
    try {
      await this.client.terminate(input.id, input.signal)
    } catch (error) {
      if (error instanceof FlooApiError && error.isNotFound) return
      throw error
    }
  }
}

/**
 * Floo sandbox provider: runs harness adapters inside isolated Floo cloud
 * sandboxes through the uniform `SandboxHandle`. Requires a Floo API key
 * (`config.apiKey` or the `FLOO_KEY` env var).
 */
export function flooSandbox(config: FlooSandboxConfig = {}): SandboxProvider {
  return new FlooProvider(config)
}
