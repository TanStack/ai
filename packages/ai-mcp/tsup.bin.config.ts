import { defineConfig } from 'tsup'

export default defineConfig({
  entry: { bin: 'src/cli/bin.ts' },
  outDir: 'dist/bin',
  format: ['esm'],
  platform: 'node',
  target: 'node18',
  // Inline the schema compiler so it is not a runtime dep of the lib.
  // jiti stays external: bundling it breaks its relative `dist/babel.cjs` load.
  noExternal: ['json-schema-to-typescript'],
  // Keep the heavy SDK + workspace pkg external (installed alongside).
  external: ['@modelcontextprotocol/sdk', '@tanstack/ai'],
  // __dirname / __filename for bundled CJS. esbuild's ESM __require still
  // throws "Dynamic require of fs" unless `require` exists in that file.
  shims: true,
  banner: {
    js: `#!/usr/bin/env node
import { createRequire as __aiMcpCreateRequire } from 'node:module'
const require = __aiMcpCreateRequire(import.meta.url)
`,
  },
})
