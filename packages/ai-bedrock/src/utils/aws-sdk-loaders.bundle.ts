import { missingOptionalPeerError } from './optional-peer'
import type * as BedrockRuntime from '@aws-sdk/client-bedrock-runtime'
import type * as CredentialProviders from '@aws-sdk/credential-providers'

const BEDROCK_RUNTIME_PKG = '@aws-sdk/client-bedrock-runtime'
const CREDENTIAL_PROVIDERS_PKG = '@aws-sdk/credential-providers'

/**
 * Opt-in statically analyzable loaders for self-contained Node/Bun server
 * bundles (`tanstack-bedrock-bundle-sdk` condition nested under `node`).
 */
export async function loadBedrockRuntime(): Promise<typeof BedrockRuntime> {
  try {
    return await import('@aws-sdk/client-bedrock-runtime')
  } catch (cause) {
    throw missingOptionalPeerError(BEDROCK_RUNTIME_PKG, cause)
  }
}

export async function loadCredentialProviders(): Promise<
  typeof CredentialProviders
> {
  try {
    return await import('@aws-sdk/credential-providers')
  } catch (cause) {
    throw missingOptionalPeerError(CREDENTIAL_PROVIDERS_PKG, cause)
  }
}
