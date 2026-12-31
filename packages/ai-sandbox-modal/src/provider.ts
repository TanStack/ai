import { ModalClient, NotFoundError } from 'modal'
import { MODAL_CAPS, ModalHandle } from './handle'
import { withCleanupFailure } from './errors'
import type { Sandbox } from 'modal'
import type {
  SandboxCapabilities,
  SandboxCreateInput,
  SandboxDestroyInput,
  SandboxHandle,
  SandboxProvider,
  SandboxResumeInput,
} from '@tanstack/ai-sandbox'

export interface ModalSandboxConfig {
  tokenId?: string
  tokenSecret?: string
  environment?: string
  appName: string
  image?: string
  workdir?: string
  timeoutMs?: number
  ports?: Array<number>
}

const DEFAULT_IMAGE = 'node:24-slim'
const DEFAULT_WORKDIR = '/workspace'
const DEFAULT_TIMEOUT_MS = 30 * 60_000

// An unknown sandbox ID fails on first use with a gRPC NOT_FOUND `ClientError`
// from nice-grpc, which `modal` does not re-export.
const GRPC_NOT_FOUND = 5

function isNotFound(error: unknown): boolean {
  return (
    error instanceof NotFoundError ||
    (error instanceof Error && 'code' in error && error.code === GRPC_NOT_FOUND)
  )
}

class ModalProvider implements SandboxProvider {
  readonly name = 'modal'
  private readonly client: ModalClient

  constructor(private readonly config: ModalSandboxConfig) {
    const { tokenId, tokenSecret } = config
    if (
      tokenId === '' ||
      tokenSecret === '' ||
      (tokenId === undefined) !== (tokenSecret === undefined)
    ) {
      throw new Error('modal: set both tokenId and tokenSecret, or neither')
    }
    this.client = new ModalClient({
      ...(config.tokenId ? { tokenId: config.tokenId } : {}),
      ...(config.tokenSecret ? { tokenSecret: config.tokenSecret } : {}),
      ...(config.environment ? { environment: config.environment } : {}),
    })
  }

  capabilities(): SandboxCapabilities {
    return MODAL_CAPS
  }

  private async prepareHandle(
    sandbox: Sandbox,
    signal: AbortSignal | undefined,
  ): Promise<ModalHandle> {
    try {
      signal?.throwIfAborted()
      await sandbox.filesystem.makeDirectory(this.workdir)
      signal?.throwIfAborted()
      return this.makeHandle(sandbox)
    } catch (error) {
      try {
        await sandbox.terminate()
      } catch (cleanupError) {
        throw withCleanupFailure(error, cleanupError)
      }
      throw error
    }
  }

  private makeHandle(sandbox: Sandbox): ModalHandle {
    return new ModalHandle({
      sandbox,
      workdir: this.workdir,
      ports: this.ports,
    })
  }

  private get workdir(): string {
    return this.config.workdir ?? DEFAULT_WORKDIR
  }

  private get ports(): Array<number> {
    return this.config.ports ?? []
  }

  async create(input: SandboxCreateInput): Promise<SandboxHandle> {
    input.signal?.throwIfAborted()
    const app = await this.client.apps.fromName(this.config.appName, {
      createIfMissing: true,
    })
    input.signal?.throwIfAborted()
    const image = this.client.images.fromRegistry(
      this.config.image ?? DEFAULT_IMAGE,
    )
    const creating = this.client.sandboxes.create(app, image, {
      command: ['sleep', 'infinity'],
      workdir: this.workdir,
      timeoutMs: this.config.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      ...(input.env ? { env: input.env } : {}),
      ...(input.id !== undefined ? { name: input.id } : {}),
      ...(this.ports.length ? { encryptedPorts: this.ports } : {}),
      ...(input.policy?.capabilities?.network === 'deny'
        ? { blockNetwork: true }
        : {}),
    })
    let sandbox: Sandbox
    try {
      sandbox = await creating
    } catch (error) {
      input.signal?.throwIfAborted()
      throw error
    }
    return this.prepareHandle(sandbox, input.signal)
  }

  private async findSandbox(id: string): Promise<Sandbox | null> {
    // `fromId` makes no server call, so it cannot tell a name from an ID.
    if (id.startsWith('sb-')) return await this.client.sandboxes.fromId(id)
    try {
      return await this.client.sandboxes.fromName(this.config.appName, id, {
        ...(this.config.environment
          ? { environment: this.config.environment }
          : {}),
      })
    } catch (error) {
      if (isNotFound(error)) return null
      throw error
    }
  }

  async resume(input: SandboxResumeInput): Promise<SandboxHandle | null> {
    input.signal?.throwIfAborted()
    try {
      const sandbox = await this.findSandbox(input.id)
      input.signal?.throwIfAborted()
      // An exited sandbox still polls. Only a running one resumes.
      if (!sandbox || (await sandbox.poll()) !== null) return null
      return this.makeHandle(sandbox)
    } catch (error) {
      if (isNotFound(error)) return null
      throw error
    }
  }

  async destroy(input: SandboxDestroyInput): Promise<void> {
    input.signal?.throwIfAborted()
    try {
      const sandbox = await this.findSandbox(input.id)
      input.signal?.throwIfAborted()
      await sandbox?.terminate()
    } catch (error) {
      if (!isNotFound(error)) throw error
    }
  }
}

export function modalSandbox(config: ModalSandboxConfig): SandboxProvider {
  return new ModalProvider(config)
}
