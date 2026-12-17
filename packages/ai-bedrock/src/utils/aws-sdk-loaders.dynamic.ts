import { importOptionalPeer } from './optional-peer'
import type * as BedrockRuntime from '@aws-sdk/client-bedrock-runtime'
import type * as CredentialProviders from '@aws-sdk/credential-providers'

/**
 * Default loaders for the optional AWS SDK peer dependencies. Specifiers are
 * held in variables so browser bundlers (e.g. Vite optimizeDeps) and projects
 * that omit these optional peers do not statically discover or fail on them.
 */
export function loadBedrockRuntime(): Promise<typeof BedrockRuntime> {
  const mod = '@aws-sdk/client-bedrock-runtime'
  return importOptionalPeer<typeof BedrockRuntime>(mod)
}

export function loadCredentialProviders(): Promise<typeof CredentialProviders> {
  const mod = '@aws-sdk/credential-providers'
  return importOptionalPeer<typeof CredentialProviders>(mod)
}
