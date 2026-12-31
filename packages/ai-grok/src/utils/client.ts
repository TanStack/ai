import { getApiKeyFromEnv } from '@tanstack/ai-utils'
import { mergeHeaders } from '@tanstack/ai-utils/http'
import type { ClientOptions } from 'openai'

export interface GrokClientConfig extends Omit<ClientOptions, 'apiKey'> {
  apiKey: string
}

/**
 * Gets Grok API key from environment variables
 * @throws Error if XAI_API_KEY is not found
 */
export function getGrokApiKeyFromEnv(): string {
  try {
    return getApiKeyFromEnv('XAI_API_KEY')
  } catch {
    throw new Error(
      'XAI_API_KEY is required. Please set it in your environment variables or use the factory function with an explicit API key.',
    )
  }
}

/**
 * Returns a Grok client config with the default xAI base URL applied
 * when not already set, and trailing slashes removed from `baseURL`.
 */
export function withGrokDefaults(config: GrokClientConfig): GrokClientConfig {
  return {
    ...config,
    // `grokRequest` appends paths to `baseURL`, so a trailing slash would
    // produce `//images/edits`. The SDK paths tolerate either form.
    baseURL: (config.baseURL || 'https://api.x.ai/v1').replace(/\/+$/, ''),
  }
}

/**
 * Sends a JSON request to an xAI endpoint the OpenAI SDK does not cover,
 * with the configured `fetch` and `defaultHeaders`.
 */
export async function grokRequest(
  config: GrokClientConfig,
  path: string,
  init?: Omit<RequestInit, 'headers'>,
): Promise<Response> {
  // workerd's fetch must be invoked with this === globalThis
  const fetchFn = config.fetch ?? globalThis.fetch.bind(globalThis)
  return await fetchFn(`${config.baseURL}${path}`, {
    ...init,
    // Same order as the SDK: `defaultHeaders` can replace or remove (with
    // `null`) the auth header, but not the body's `Content-Type`.
    headers: mergeHeaders(
      { Authorization: `Bearer ${config.apiKey}` },
      config.defaultHeaders,
      { 'Content-Type': 'application/json' },
    ),
  })
}
