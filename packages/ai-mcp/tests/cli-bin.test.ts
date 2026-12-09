import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'tsup'
import { describe, expect, it } from 'vitest'
import binConfig from '../tsup.bin.config'

// Source tests never load the published ESM bundle. This runs that bundle.
describe('tanstack-ai-mcp bundle', () => {
  it('prints usage and loads mcp.config.ts', async () => {
    const pkgRoot = fileURLToPath(new URL('..', import.meta.url))
    const outDir = join(pkgRoot, '.tsup/cli-bin-test')
    const cwd = mkdtempSync(join(tmpdir(), 'ai-mcp-cfg-'))
    try {
      await build({
        ...binConfig,
        entry: { bin: join(pkgRoot, 'src/cli/bin.ts') },
        outDir,
        tsconfig: join(pkgRoot, 'tsconfig.json'),
        silent: true,
        clean: true,
      })
      const bin = join(outDir, 'bin.js')
      const usage = spawnSync(process.execPath, [bin], { encoding: 'utf8' })
      expect(usage.status).toBe(0)
      expect(usage.stderr).toContain('Usage: tanstack-ai-mcp generate')
      expect(usage.stderr).not.toContain('Dynamic require')

      writeFileSync(
        join(cwd, 'mcp.config.ts'),
        'export default { servers: {}, outFile: "./out.ts" }\n',
      )
      const generated = spawnSync(process.execPath, [bin, 'generate'], {
        cwd,
        encoding: 'utf8',
      })
      expect(generated.status).toBe(0)
      expect(generated.stderr).not.toContain('Dynamic require')
      expect(generated.stderr).not.toContain('Cannot find module')
      expect(readFileSync(join(cwd, 'out.ts'), 'utf8')).toContain(
        'export interface MCPServers',
      )
    } finally {
      rmSync(outDir, { recursive: true, force: true })
      rmSync(cwd, { recursive: true, force: true })
    }
  })
})
