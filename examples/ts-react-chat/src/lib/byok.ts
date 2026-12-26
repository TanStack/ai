import { falByok } from '@tanstack/ai-fal/byok'
import { reactorByok } from '@tanstack/ai-reactor/byok'
import { worldlabsByok } from '@tanstack/ai-worldlabs/byok'
import {
  defineByokProvider,
  ByokBlockedError,
  ByokMissingError,
  isByokMissingBody,
} from '@tanstack/ai/byok'
import { anthropicByok } from '@tanstack/ai-anthropic/byok'
import { defineByok, defaultByokStorage } from '@tanstack/ai-client/byok'
import { byteplusByok, byteplusVoiceByok } from '@tanstack/ai-byteplus/byok'
import {
  cloudflareAccountByok,
  cloudflareByok,
} from '@tanstack/ai-cloudflare/byok'
import { geminiByok } from '@tanstack/ai-gemini/byok'
import { grokByok } from '@tanstack/ai-grok/byok'
import { groqByok } from '@tanstack/ai-groq/byok'
import { openaiByok } from '@tanstack/ai-openai/byok'
import { openrouterByok } from '@tanstack/ai-openrouter/byok'
import { zaiByok } from '@tanstack/ai-zai/byok'
import { createServerFn } from '@tanstack/react-start'
import type { ProviderId } from '@tanstack/ai/byok'
import type { Provider } from '@/lib/model-selection'

export {
  falByok,
  reactorByok,
  worldlabsByok,
  geminiByok,
  grokByok,
  openrouterByok,
  byteplusByok,
}

export const pixelRouterByok = defineByokProvider({
  id: 'pixelrouter',
  label: 'Pixel Router',
})

export const KEYED_PROVIDERS = [
  pixelRouterByok,
  falByok,
  reactorByok,
  worldlabsByok,
  openaiByok,
  anthropicByok,
  geminiByok,
  openrouterByok,
  groqByok,
  grokByok,
  byteplusByok,
  byteplusVoiceByok,
  cloudflareByok,
  cloudflareAccountByok,
  zaiByok,
] as const

/**
 * Providers whose credential is more than one value. The store still keeps
 * one entry per id (so env fallback and relay headers work per value), but
 * the key dialog shows each group as a single card.
 */
export const KEY_GROUPS = [
  {
    id: 'cloudflare',
    label: 'Cloudflare',
    fields: [
      { provider: cloudflareAccountByok, label: 'Account ID', secret: false },
      { provider: cloudflareByok, label: 'API token', secret: true },
    ],
  },
] as const

export const byok = defineByok({
  storage: defaultByokStorage(),
  providers: KEYED_PROVIDERS,
})

// Let the relay decide when a key is missing. The server prefers the
// `x-byok-*` header, then env. Without coverage, the client would block
// the send before env fallback can run.
byok.setServerCoverage(true)

export function toByokProvider(
  provider: Provider | 'xai' | 'fal' | 'reactor' | 'worldlabs' | 'pixelrouter',
): ProviderId | undefined {
  if (provider === 'xai') return grokByok.id
  if (provider === 'gemini-interactions') return geminiByok.id
  const match = KEYED_PROVIDERS.find((entry) => entry.id === provider)
  return match?.id
}

/** Booleans only — which keyed providers have an env key on the relay. */
export const getEnvKeyStatus = createServerFn({ method: 'GET' }).handler(
  (): Record<string, boolean> => {
    const status: Record<string, boolean> = {}
    for (const provider of KEYED_PROVIDERS) {
      status[provider.id] = (provider.env ?? []).some((name) =>
        Boolean(process.env[name]),
      )
    }
    return status
  },
)

function byokMissingFromUnknown(value: unknown): ByokMissingError | null {
  if (value instanceof ByokMissingError) return value
  if (isByokMissingBody(value)) {
    return new ByokMissingError(value.error.provider)
  }
  if (!(value instanceof Error)) return null
  try {
    const parsed: unknown = JSON.parse(value.message)
    if (isByokMissingBody(parsed)) {
      return new ByokMissingError(parsed.error.provider)
    }
  } catch {
    // The message is not a byok_missing JSON body.
  }
  return null
}

/**
 * Start serializes a thrown `byokMissing()` Response as a 401 whose body
 * is the JSON string. Rehydrate that (or a raw Response) into
 * `ByokMissingError` so generation hooks and Live/World can `byok.request`.
 */
async function throwIfFailedResponse(response: Response): Promise<never> {
  const text = await response.clone().text()
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    parsed = null
  }
  const missing = byokMissingFromUnknown(parsed)
  if (missing) throw missing
  throw new Error(
    `Request failed (${response.status})${text ? `: ${text}` : ''}`,
  )
}

export async function callWithByok<T>(task: Promise<T>): Promise<T> {
  try {
    const result = await task
    if (result instanceof Response && !result.ok) {
      await throwIfFailedResponse(result)
    }
    return result
  } catch (error) {
    if (error instanceof Response) {
      await throwIfFailedResponse(error)
    }
    const missing = byokMissingFromUnknown(error)
    if (missing) throw missing
    throw error
  }
}

/** Open the key dialog for a missing or locked key. */
export function requestByokFromError(error: unknown): void {
  if (error instanceof ByokMissingError) {
    byok.request(error.provider, 'missing')
    return
  }
  if (error instanceof ByokBlockedError) {
    byok.request(error.provider, error.reason)
  }
}
