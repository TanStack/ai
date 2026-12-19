import { BaseImageAdapter, BaseVideoAdapter } from '@tanstack/ai/adapters'
import type { MediaPrompt, VideoStatusResult } from '@tanstack/ai'

type Row = Record<string, unknown>

function amount(value: unknown) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
    throw new Error('Invalid USD amount')
  return value
}

async function start(
  key: string,
  type: 'image' | 'video',
  prompt: MediaPrompt,
  requestId: string,
  signal?: AbortSignal,
) {
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requestId))
    throw new Error('Invalid request ID')
  const sandbox = key.startsWith('pr_test_')
  if (!/^pr_(test_[a-f0-9]{48}|live_[a-f0-9]{64})$/.test(key))
    throw new Error('Invalid Pixel Router key')
  const text =
    typeof prompt === 'string'
      ? prompt
      : prompt
          .map((part) => {
            if (part.type !== 'text') throw new Error('Use a text prompt')
            return part.content
          })
          .join(' ')
  if (!text.trim()) throw new Error('Enter a prompt')
  const body = {
    type,
    prompt: text,
    model: 'auto',
    aspect_ratio: '16:9',
    max_cost: type === 'image' ? 0.25 : 2,
  }
  async function api(path: string, post = false, abort = signal) {
    const timeout = AbortSignal.timeout(45000)
    const res = await fetch('https://pixelrouter.ai/v1/' + path, {
      redirect: 'error',
      method: post ? 'POST' : 'GET',
      signal: abort ? AbortSignal.any([abort, timeout]) : timeout,
      headers: {
        Authorization: 'Bearer ' + key,
        'Content-Type': 'application/json',
        ...(path === 'generations' ? { 'Idempotency-Key': requestId } : {}),
      },
      body: post ? JSON.stringify(body) : undefined,
    })
    if (!res.ok) {
      await res.body?.cancel().catch(() => {})
      throw new Error('Pixel Router HTTP ' + res.status)
    }
    const row = (await res.json()) as Row
    if (row.sandbox !== sandbox) throw new Error('Unexpected mode')
    return row
  }
  function check(row: Row) {
    const cost = amount(row.cost_usd)
    if (
      row.type !== type ||
      typeof row.model !== 'string' ||
      !row.model.includes('/') ||
      (body.model !== 'auto' && row.model !== body.model) ||
      cost > body.max_cost
    )
      throw new Error('Unexpected model or price')
    return { model: row.model, cost }
  }
  // Lock Auto to its quoted model and price before submitting.
  for (let i = 0; i < 2; i++) {
    const quote = check(await api('quotes', true))
    body.model = quote.model
    body.max_cost = quote.cost || 0.000001
  }
  const wallet = await api('balance')
  if (
    wallet.frozen !== false ||
    amount(wallet.available_usd) < body.max_cost ||
    (wallet.key_remaining_usd != null &&
      amount(wallet.key_remaining_usd) < body.max_cost)
  )
    throw new Error('Check your Pixel Router balance')
  let row: Row
  try {
    row = await api('generations', true)
  } catch {
    throw new Error(
      'Submission uncertain. Check Pixel Router activity before retrying request ' +
        requestId,
    )
  }
  const id = row.id
  if (
    typeof id !== 'string' ||
    !id.startsWith(sandbox ? 'gen_' : 'live_') ||
    !/^(gen|live)_[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)
  )
    throw new Error(
      'Missing receipt. Check Pixel Router activity before retrying request ' +
        requestId,
    )
  const receipt = id
  const failure = () =>
    new Error(
      'Check Pixel Router job ' +
        receipt +
        ' before retrying. The job may still run and incur charges.',
    )
  function validateReceipt() {
    if (row.id !== receipt) throw failure()
    if (row.status === 'completed' || row.cost_usd !== undefined) check(row)
  }
  try {
    validateReceipt()
  } catch {
    throw failure()
  }
  async function status(abort?: AbortSignal): Promise<VideoStatusResult> {
    try {
      if (row.status === 'pending' || row.status === 'unknown')
        row = await api('generations/' + receipt, false, abort)
      validateReceipt()
    } catch {
      throw failure()
    }
    if (!['completed', 'pending', 'unknown'].includes(String(row.status)))
      return {
        jobId: receipt,
        status: 'failed',
        error: 'Check failed Pixel Router job ' + receipt,
      }
    return {
      jobId: receipt,
      status: row.status === 'completed' ? 'completed' : 'processing',
    }
  }
  function output() {
    if (row.status !== 'completed' || typeof row.output !== 'string')
      throw failure()
    const url = new URL(
      sandbox && row.output.startsWith('/media/')
        ? 'https://pixelrouter.ai' + row.output
        : row.output,
    )
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      (sandbox &&
        (url.hostname !== 'pixelrouter.ai' ||
          !url.pathname.startsWith('/media/')))
    )
      throw failure()
    return url.href
  }
  return {
    id,
    status,
    failure,
    output: () => {
      try {
        return output()
      } catch {
        throw failure()
      }
    },
  }
}

export class PixelRouterImage extends BaseImageAdapter {
  readonly name = 'pixelrouter'
  constructor(
    key: string,
    private readonly requestId: string,
  ) {
    super('pixelrouter-image', { apiKey: key })
  }
  async generateImages(
    options: Parameters<BaseImageAdapter['generateImages']>[0],
  ) {
    if ((options.numberOfImages ?? 1) !== 1)
      throw new Error('Request one image')
    const job = await start(
      this.config.apiKey!,
      'image',
      options.prompt,
      this.requestId,
      options.abortSignal,
    )
    const deadline = Date.now() + 900000
    while (true) {
      const remaining = deadline - Date.now()
      if (remaining <= 0 || options.abortSignal?.aborted) throw job.failure()
      const timeout = AbortSignal.timeout(remaining)
      const signal = options.abortSignal
        ? AbortSignal.any([timeout, options.abortSignal])
        : timeout
      const state = await job.status(signal)
      if (state.status === 'completed') break
      if (state.status === 'failed') throw new Error(state.error)
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(5000, Math.max(0, deadline - Date.now()))),
      )
    }
    return { id: job.id, model: this.model, images: [{ url: job.output() }] }
  }
}

// The example creates one adapter per server stream. The same instance owns all polls.
export class PixelRouterVideo extends BaseVideoAdapter {
  readonly name = 'pixelrouter'
  private job?: Awaited<ReturnType<typeof start>>
  constructor(
    key: string,
    private readonly requestId: string,
  ) {
    super({ apiKey: key }, 'pixelrouter-video')
  }
  async createVideoJob(
    options: Parameters<BaseVideoAdapter['createVideoJob']>[0],
  ) {
    this.job = await start(
      this.config.apiKey!,
      'video',
      options.prompt,
      this.requestId,
      options.abortSignal,
    )
    return { model: this.model, jobId: this.job.id }
  }
  async getVideoStatus(id: string, options?: { abortSignal?: AbortSignal }) {
    if (this.job?.id !== id) throw new Error('Unknown receipt')
    return this.job.status(options?.abortSignal)
  }
  async getVideo(id: string) {
    if (this.job?.id !== id) throw new Error('Unknown receipt')
    return { jobId: id, url: this.job.output() }
  }
}
