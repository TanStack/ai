import { ByokUnresolvedProviderError, isProviderId } from '@tanstack/ai/byok'
import type { ProviderId } from '@tanstack/ai/byok'
import type { ByokClient } from './client'

export const registeredProviderIds = new WeakMap<
  ByokClient,
  Array<ProviderId>
>()

/**
 * Provider to stamp when the caller did not pass a slug.
 * One saved key wins. Else the only provider listed in `defineByok({ providers })`.
 */
export function byokFallbackProviderId(byok: ByokClient) {
  const savedIds = Object.entries(byok.keys())
    .filter((entry) => Boolean(entry[1]))
    .map((entry) => entry[0])
    .filter(isProviderId)
  if (savedIds.length === 1) return savedIds[0]
  const registered = registeredProviderIds.get(byok) ?? []
  if (registered.length === 1) return registered[0]
  return undefined
}

export function resolveByokProviderId(
  byokProvider: (() => string | undefined) | undefined,
  ...candidates: Array<unknown>
): ProviderId | undefined {
  const fromFn = byokProvider?.()
  if (isProviderId(fromFn)) return fromFn
  for (const candidate of candidates) {
    if (isProviderId(candidate)) return candidate
  }
  return undefined
}

/**
 * Prepare and stamp headers for one resolved slug. Throws instead of
 * attaching every stored key when the slug is missing.
 */
export async function prepareResolvedByokHeaders(
  byok: ByokClient,
  provider: ProviderId | undefined,
): Promise<Record<string, string>> {
  if (!provider) {
    throw new ByokUnresolvedProviderError()
  }
  await byok.prepare(provider)
  return byok.headers(provider)
}
