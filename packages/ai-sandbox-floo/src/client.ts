/**
 * Minimal client for the Floo sandbox REST API, on the global `fetch` (no
 * SDK dependency). Endpoints, verified against Floo's published API
 * reference on 2026-12-09:
 *
 *   POST /v1/orgs/sandboxes                            create a sandbox
 *   POST /v1/orgs/sandboxes/{id}/exec                  run a command
 *   PUT  /v1/orgs/sandboxes/{id}/files/content?path=   write a file
 *   POST /v1/orgs/sandboxes/{id}/terminate             end a sandbox
 *
 * Docs: https://getfloo.com/docs/api-reference/sandboxes/create-org-sandbox
 *
 * Auth is a Floo API key sent as `Authorization: Bearer <key>`, read from
 * `config.apiKey`, else the `FLOO_KEY` env var, else `FLOO_API_KEY` (the
 * name the floo-sandbox Python SDK uses).
 */

export interface FlooClientConfig {
  /** Floo API key. Falls back to `FLOO_KEY`, then `FLOO_API_KEY`. */
  apiKey?: string
  /**
   * API base URL, including the `/v1` prefix. Defaults to
   * `https://api.getfloo.com/v1`.
   */
  apiUrl?: string
  /** Org id, sent as the `X-Floo-Org-Id` header when set. */
  orgId?: string
}

export interface FlooExecResult {
  exit_code: number
  stdout: string
  stderr: string
  timed_out: boolean
  truncated: boolean
}

export interface FlooCreateSandboxBody {
  app: string
  timeout: number
  env?: Record<string, string>
  name?: string
  tags?: Record<string, string>
  block_network?: boolean
}

export class FlooApiError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'FlooApiError'
    this.status = status
  }

  get isNotFound(): boolean {
    return this.status === 404
  }
}

const DEFAULT_API_URL = 'https://api.getfloo.com/v1'

export class FlooSandboxClient {
  private readonly apiKey: string
  private readonly apiUrl: string
  private readonly orgId: string | undefined

  constructor(config: FlooClientConfig = {}) {
    const apiKey =
      config.apiKey ?? process.env.FLOO_KEY ?? process.env.FLOO_API_KEY
    if (!apiKey) {
      throw new Error(
        'floo: no API key. Pass `apiKey` to flooSandbox() or set the FLOO_KEY environment variable.',
      )
    }
    this.apiKey = apiKey
    this.apiUrl = (config.apiUrl ?? DEFAULT_API_URL).replace(/\/$/, '')
    this.orgId = config.orgId
  }

  private async request<T>(
    path: string,
    init: RequestInit & { signal?: AbortSignal },
  ): Promise<T> {
    const res = await fetch(`${this.apiUrl}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
        ...(this.orgId !== undefined
          ? { 'X-Floo-Org-Id': this.orgId }
          : {}),
        ...init.headers,
      },
    })
    const text = await res.text()
    if (!res.ok) {
      throw new FlooApiError(
        res.status,
        `floo: ${init.method ?? 'GET'} ${path} failed: ${res.status} ${text}`,
      )
    }
    return (text ? JSON.parse(text) : null) as T
  }

  /** Create a sandbox; resolves with its provider-assigned id. */
  async createSandbox(
    body: FlooCreateSandboxBody,
    signal?: AbortSignal,
  ): Promise<{ id: string }> {
    return this.request<{ id: string }>('/orgs/sandboxes', {
      method: 'POST',
      body: JSON.stringify(body),
      ...(signal !== undefined ? { signal } : {}),
    })
  }

  /** Run one command (argv form) to completion in the sandbox. */
  async exec(
    sandboxId: string,
    command: Array<string>,
    workdir: string,
    signal?: AbortSignal,
  ): Promise<FlooExecResult> {
    return this.request<FlooExecResult>(
      `/orgs/sandboxes/${encodeURIComponent(sandboxId)}/exec`,
      {
        method: 'POST',
        body: JSON.stringify({ command, workdir }),
        ...(signal !== undefined ? { signal } : {}),
      },
    )
  }

  /** Write a text file; parent directories are made as needed. */
  async writeFile(
    sandboxId: string,
    path: string,
    content: string,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.request(
      `/orgs/sandboxes/${encodeURIComponent(sandboxId)}/files/content?path=${encodeURIComponent(path)}`,
      {
        method: 'PUT',
        body: JSON.stringify({ content, encoding: 'utf-8' }),
        ...(signal !== undefined ? { signal } : {}),
      },
    )
  }

  /** End a sandbox now; its commands stop and its files are deleted. */
  async terminate(sandboxId: string, signal?: AbortSignal): Promise<void> {
    await this.request(
      `/orgs/sandboxes/${encodeURIComponent(sandboxId)}/terminate`,
      {
        method: 'POST',
        body: JSON.stringify({}),
        ...(signal !== undefined ? { signal } : {}),
      },
    )
  }
}
