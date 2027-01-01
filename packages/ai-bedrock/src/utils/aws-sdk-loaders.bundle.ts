/**
 * Opt-in statically analyzable loader for self-contained Node/Bun server
 * bundles (`tanstack-bedrock-bundle-sdk` condition nested under `node`).
 */
export function loadPeer(mod: string): Promise<unknown> {
  switch (mod) {
    case '@aws-sdk/client-bedrock-runtime':
      return import('@aws-sdk/client-bedrock-runtime')
    case '@aws-sdk/credential-providers':
      return import('@aws-sdk/credential-providers')
    default:
      return import(/* @vite-ignore */ mod)
  }
}
