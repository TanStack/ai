/**
 * Default loader for optional peer dependencies. The non-literal specifier
 * keeps browser bundlers (e.g. Vite optimizeDeps) and projects without the
 * optional AWS SDK peers from statically discovering or failing on them.
 */
export function loadPeer(mod: string): Promise<unknown> {
  return import(/* @vite-ignore */ mod)
}
