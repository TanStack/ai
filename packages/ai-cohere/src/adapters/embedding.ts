import { BaseEmbeddingAdapter } from '@tanstack/ai/adapters'
import { toRunErrorPayload } from '@tanstack/ai/adapter-internals'
import { arrayBufferToBase64, generateId } from '@tanstack/ai-utils'
import {
  isFileSource,
  resolveEmbeddingInput,
  unsupportedFileSourceError,
} from '@tanstack/ai'
import { fetchWithTimeout, getCohereApiKeyFromEnv } from '../utils/client'
import { createCohereClient } from '../client'
import type {
  EmbeddingOptions,
  EmbeddingResult,
  ImagePart,
  TokenUsage,
} from '@tanstack/ai'
import type {
  CohereEmbeddingModel,
  CohereEmbeddingModelInputModalitiesByName,
  CohereEmbeddingModelProviderOptionsByName,
} from '../model-meta'
import type { CohereEmbeddingProviderOptions } from '../embedding/embedding-provider-options'
import type { CohereClientConfig } from '../utils/client'
import type {
  CoherePostV2EmbedBody,
  EmbedContent,
} from '../generated/client/types'

/**
 * Configuration for Cohere embedding adapter.
 */
export interface CohereEmbeddingConfig extends CohereClientConfig {
  /**
   * Default `modelOptions` for every call. The activity merges them under
   * the call's `modelOptions`. A key the call sets replaces the default key
   * in full.
   */
  defaultModelOptions?: CohereEmbeddingProviderOptions
}

const DEFAULT_TIMEOUT_MS = 30_000

/** Cohere v2/embed accepts at most 96 inputs per request. */
const COHERE_MAX_BATCH_SIZE = 96

/** Redirects followed when downloading an image URL. Each hop is re-checked. */
const MAX_IMAGE_REDIRECTS = 5

/**
 * Returns true when `url` is malformed, non-http(s), or targets a private /
 * loopback / link-local host. Used to block SSRF via `allowUrlFetch`.
 *
 * This checks the literal host only: a public hostname that resolves to a
 * private address (DNS rebinding) still passes, so it is a backstop rather
 * than a complete egress control.
 */
function isPrivateOrInternalUrl(url: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return true
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return true
  }
  return isPrivateOrInternalHost(parsed.hostname)
}

function isPrivateOrInternalHost(hostname: string): boolean {
  // A trailing dot (`localhost.`) names the same host, and `URL` keeps IPv6
  // hostnames bracketed.
  const host = hostname
    .toLowerCase()
    .replace(/\.$/, '')
    .replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host.endsWith('.localhost')) return true

  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (ipv4) {
    const a = Number(ipv4[1])
    const b = Number(ipv4[2])
    // `0.0.0.0/8` reaches this machine; `127.0.0.0/8` is loopback.
    if (a === 0 || a === 10 || a === 127) return true
    // Shared address space. Some clouds keep metadata here.
    if (a === 100 && b >= 64 && b <= 127) return true
    // Link-local, with the cloud metadata address 169.254.169.254.
    if (a === 169 && b === 254) return true
    if (a === 172 && b >= 16 && b <= 31) return true
    if (a === 192 && b === 168) return true
    // Multicast and reserved.
    if (a >= 224) return true
    return false
  }

  if (host.startsWith('::')) {
    // IPv4-mapped IPv6 — re-check the embedded address. `new URL()`
    // normalizes `::ffff:127.0.0.1` to the hex form `::ffff:7f00:1`. Every
    // other `::` address (`::`, `::1`, the old compatible form) is internal.
    const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host)
    if (!mapped?.[1] || !mapped[2]) return true
    const high = Number.parseInt(mapped[1], 16)
    const low = Number.parseInt(mapped[2], 16)
    return isPrivateOrInternalHost(
      `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`,
    )
  }
  if (/^f[cd][0-9a-f]{2}:/.test(host)) return true // unique-local fc00::/7
  if (/^fe[89ab][0-9a-f]:/.test(host)) return true // link-local fe80::/10
  if (/^ff[0-9a-f]{2}:/.test(host)) return true // multicast ff00::/8
  return false
}

/**
 * Cohere Embedding Adapter
 *
 * Tree-shakeable adapter for Cohere multimodal embeddings (embed-v4.0),
 * implemented with plain `fetch` against the v2/embed endpoint — no Cohere
 * SDK dependency.
 *
 * Features:
 * - Batch embedding (the input array is sent in requests of at most 96
 *   inputs, the v2/embed per-request limit, and the results are merged)
 * - Multimodal inputs: text, images, and fused text+image items (one vector
 *   per input item)
 * - Matryoshka dimension reduction via the top-level `dimensions` option
 *   (mapped to Cohere's `output_dimension`)
 */
export class CohereEmbeddingAdapter<
  TModel extends CohereEmbeddingModel,
> extends BaseEmbeddingAdapter<
  TModel,
  CohereEmbeddingProviderOptions,
  CohereEmbeddingModelProviderOptionsByName,
  CohereEmbeddingModelInputModalitiesByName
> {
  readonly name = 'cohere' as const

  protected clientConfig: CohereClientConfig

  constructor(config: CohereEmbeddingConfig, model: TModel) {
    const { defaultModelOptions, ...clientConfig } = config
    super(model, { defaultModelOptions })
    this.clientConfig = clientConfig
  }

  async createEmbeddings(
    options: EmbeddingOptions<CohereEmbeddingProviderOptions>,
  ): Promise<EmbeddingResult> {
    const { model, logger, modelOptions } = options

    try {
      // The provider options type makes `modelOptions` required at the
      // embed() call site; this guard covers untyped/dynamic callers.
      const inputType: CohereEmbeddingProviderOptions['inputType'] | undefined =
        modelOptions?.inputType
      if (!inputType) {
        throw new Error(
          `Cohere embeddings require modelOptions.inputType ('search_document' | 'search_query' | 'classification' | 'clustering').`,
        )
      }

      const resolved = resolveEmbeddingInput(options.input)
      const inputs = await Promise.all(
        resolved.map(async (item) => {
          const content: Array<EmbedContent> = item.texts.map((text) => ({
            type: 'text',
            text,
          }))
          for (const image of item.images) {
            content.push({
              type: 'image_url',
              image_url: {
                url: await this.resolveImageUrl(image, options.abortSignal),
              },
            })
          }
          return { content }
        }),
      )

      const timeoutMs = this.clientConfig.timeout ?? DEFAULT_TIMEOUT_MS
      // Buffers the body inside the deadline, so a stalled body still times out.
      const client = createCohereClient(this.clientConfig, (url, init) =>
        fetchWithTimeout(
          url,
          init,
          timeoutMs,
          async (response) =>
            new Response(await response.arrayBuffer(), response),
        ),
      )

      const vectors: Array<Array<number>> = []
      let inputTokens: number | undefined
      for (
        let start = 0;
        start < inputs.length;
        start += COHERE_MAX_BATCH_SIZE
      ) {
        const batch = inputs.slice(start, start + COHERE_MAX_BATCH_SIZE)

        // embedding_types is pinned to ['float'] (overriding any disagreeing
        // modelOptions.embeddingTypes) so vectors are always number[].
        const body: CoherePostV2EmbedBody = {
          // @ts-expect-error public type mismatch: `EmbeddingOptions.model` is any string, the document enumerates Cohere model ids.
          model,
          inputs: batch,
          input_type: inputType,
          embedding_types: ['float'],
        }
        const truncate = modelOptions?.truncate
        if (truncate !== undefined) {
          body.truncate = truncate
        }
        if (options.dimensions !== undefined) {
          body.output_dimension = options.dimensions
        }

        logger.request(
          `activity=embed provider=${this.name} model=${model} inputs=${batch.length}`,
          { provider: this.name, model },
        )

        const data = await client.embed(body, options.abortSignal)

        const batchVectors = data.embeddings?.float
        if (!batchVectors) {
          throw new Error(
            'Cohere embed response did not include float embeddings',
          )
        }
        if (batchVectors.length !== batch.length) {
          throw new Error(
            `Cohere embed returned ${batchVectors.length} embeddings for ${batch.length} inputs`,
          )
        }
        vectors.push(...batchVectors)

        const batchTokens = data.meta?.billed_units?.input_tokens
        if (batchTokens !== undefined) {
          inputTokens = (inputTokens ?? 0) + batchTokens
        }
      }

      const result: EmbeddingResult = {
        id: generateId(this.name),
        model,
        embeddings: vectors.map((vector, index) => ({ vector, index })),
      }

      if (inputTokens !== undefined) {
        const usage: TokenUsage = {
          promptTokens: inputTokens,
          completionTokens: 0,
          totalTokens: inputTokens,
        }
        result.usage = usage
      }

      return result
    } catch (error: unknown) {
      logger.errors(`${this.name}.createEmbeddings fatal`, {
        error: toRunErrorPayload(error, `${this.name}.createEmbeddings failed`),
        source: `${this.name}.createEmbeddings`,
      })
      throw error
    }
  }

  /**
   * Resolves an image part to a URL Cohere accepts. Cohere does not fetch
   * remote image URLs, so everything is normalized to a `data:` URI unless
   * the caller already provided one.
   */
  protected async resolveImageUrl(
    image: ImagePart,
    signal?: AbortSignal,
  ): Promise<string> {
    const source = image.source
    if (isFileSource(source)) throw unsupportedFileSourceError(this.name)

    if (source.type === 'data') {
      return `data:${source.mimeType};base64,${source.value}`
    }

    if (source.value.startsWith('data:')) {
      return source.value
    }

    if (!this.clientConfig.allowUrlFetch) {
      throw new Error(
        'Cohere does not fetch remote image URLs; pass base64 data or a data: URI (or enable config.allowUrlFetch to have the adapter download it)',
      )
    }

    // Follow redirects by hand so every hop goes through the private-host
    // check: with the default `redirect: 'follow'`, a public URL could 302
    // straight to a metadata or loopback address the check never saw. The
    // configured timeout covers the whole chain, not each hop.
    const deadline =
      Date.now() + (this.clientConfig.timeout ?? DEFAULT_TIMEOUT_MS)
    let url = source.value
    for (let redirects = 0; ; redirects++) {
      if (isPrivateOrInternalUrl(url)) {
        throw new Error(
          `Refusing to fetch internal or private URL for Cohere embedding: ${url}`,
        )
      }
      const downloaded = await fetchWithTimeout(
        url,
        { redirect: 'manual', ...(signal ? { signal } : {}) },
        Math.max(deadline - Date.now(), 1),
        async (
          response,
        ): Promise<
          | { redirectTo: string }
          | { mimeType: string; bytes: ArrayBuffer }
        > => {
          const location = [301, 302, 303, 307, 308].includes(response.status)
            ? response.headers.get('location')
            : null
          if (location) {
            response.body?.cancel().catch(() => {})
            return { redirectTo: new URL(location, url).href }
          }
          if (!response.ok) {
            throw new Error(
              `Failed to fetch image URL for Cohere embedding (${response.status}): ${url}`,
            )
          }
          return {
            mimeType:
              response.headers.get('content-type') ??
              source.mimeType ??
              'application/octet-stream',
            bytes: await response.arrayBuffer(),
          }
        },
      )
      if (!('redirectTo' in downloaded)) {
        return `data:${downloaded.mimeType};base64,${arrayBufferToBase64(downloaded.bytes)}`
      }
      if (redirects >= MAX_IMAGE_REDIRECTS) {
        throw new Error(
          `Too many redirects fetching image URL for Cohere embedding: ${source.value}`,
        )
      }
      url = downloaded.redirectTo
    }
  }
}

/**
 * Creates a Cohere embedding adapter with explicit API key.
 * Type resolution happens here at the call site.
 *
 * @param model - The model name (e.g., 'embed-v4.0')
 * @param apiKey - Your Cohere API key
 * @param config - Optional additional configuration
 * @returns Configured Cohere embedding adapter instance with resolved types
 *
 * @example
 * ```typescript
 * const adapter = createCohereEmbedding('embed-v4.0', 'api_key');
 *
 * const result = await embed({
 *   adapter,
 *   input: 'a red guitar',
 *   modelOptions: { inputType: 'search_document' }
 * });
 * ```
 */
export function createCohereEmbedding<TModel extends CohereEmbeddingModel>(
  model: TModel,
  apiKey: string,
  config?: Omit<CohereEmbeddingConfig, 'apiKey'>,
): CohereEmbeddingAdapter<TModel> {
  return new CohereEmbeddingAdapter({ apiKey, ...config }, model)
}

/**
 * Creates a Cohere embedding adapter using the `COHERE_API_KEY` environment variable.
 * Type resolution happens here at the call site.
 *
 * Looks for `COHERE_API_KEY` in:
 * - `process.env` (Node.js)
 * - `window.env` (Browser with injected env)
 *
 * @param model - The model name (e.g., 'embed-v4.0')
 * @param config - Optional configuration (excluding apiKey which is auto-detected)
 * @returns Configured Cohere embedding adapter instance with resolved types
 * @throws Error if COHERE_API_KEY is not found in environment
 *
 * @example
 * ```typescript
 * // Automatically uses COHERE_API_KEY from environment
 * const adapter = cohereEmbedding('embed-v4.0');
 *
 * const result = await embed({
 *   adapter,
 *   input: ['a red guitar', 'a blue drum kit'],
 *   modelOptions: { inputType: 'search_query' },
 *   dimensions: 1024
 * });
 *
 * console.log(result.embeddings[0].vector)
 * ```
 */
export function cohereEmbedding<TModel extends CohereEmbeddingModel>(
  model: TModel,
  config?: Omit<CohereEmbeddingConfig, 'apiKey'>,
): CohereEmbeddingAdapter<TModel> {
  const apiKey = getCohereApiKeyFromEnv()
  return createCohereEmbedding(model, apiKey, config)
}
