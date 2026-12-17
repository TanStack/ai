/**
 * Builds the actionable error thrown when an optional AWS SDK peer dependency
 * cannot be loaded at runtime.
 */
export function missingOptionalPeerError(mod: string, cause: unknown): Error {
  return new Error(
    `@tanstack/ai-bedrock could not load "${mod}". It is an optional peer ` +
      `dependency. Install it: npm install ${mod}`,
    { cause },
  )
}

/**
 * Loads an optional peer dependency of this package (the AWS SDK parts). If
 * the import fails, throws an error that names the package to install. The
 * original error is kept as `cause`.
 */
export async function importOptionalPeer<T>(mod: string): Promise<T> {
  try {
    return (await import(/* @vite-ignore */ mod)) as T
  } catch (cause) {
    throw missingOptionalPeerError(mod, cause)
  }
}
