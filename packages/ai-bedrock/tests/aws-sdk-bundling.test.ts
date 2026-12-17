import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build as viteBuild, loadConfigFromFile } from 'vite'
import type { PluginOption } from 'vite'
import { describe, expect, it } from 'vitest'
import {
  loadBedrockRuntime as loadBedrockRuntimeBundle,
  loadCredentialProviders as loadCredentialProvidersBundle,
} from '../src/utils/aws-sdk-loaders.bundle'
import {
  loadBedrockRuntime as loadBedrockRuntimeDynamic,
  loadCredentialProviders as loadCredentialProvidersDynamic,
} from '../src/utils/aws-sdk-loaders.dynamic'
import { missingOptionalPeerError } from '../src/utils/optional-peer'

const pkgDir = fileURLToPath(new URL('..', import.meta.url))
const srcIndex = path.join(pkgDir, 'src/index.ts')
const srcByok = path.join(pkgDir, 'src/byok.ts')
const dynamicLoader = path.join(pkgDir, 'src/utils/aws-sdk-loaders.dynamic.ts')
const bundleLoader = path.join(pkgDir, 'src/utils/aws-sdk-loaders.bundle.ts')

function collectChunkModules(
  result: Awaited<ReturnType<typeof viteBuild>>,
): Array<string> {
  const outputs = Array.isArray(result) ? result : [result]
  const modules: Array<string> = []
  for (const out of outputs) {
    if (!('output' in out)) continue
    for (const chunk of out.output) {
      if (chunk.type === 'chunk') {
        modules.push(...Object.keys(chunk.modules))
      }
    }
  }
  return modules
}

function stripDtsPlugins(plugin: PluginOption): PluginOption {
  if (Array.isArray(plugin)) {
    return plugin.map(stripDtsPlugins)
  }
  if (
    typeof plugin === 'object' &&
    plugin !== null &&
    'name' in plugin &&
    typeof plugin.name === 'string' &&
    plugin.name.includes('dts')
  ) {
    return false
  }
  return plugin
}

function hasPeerModule(modules: Array<string>, pkgName: string): boolean {
  const escaped = pkgName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp(
    `(?:^|[/\\\\])node_modules[/\\\\]${escaped}[/\\\\]`,
  )
  return modules.some((mod) => pattern.test(mod))
}

describe('AWS SDK bundling loaders (#929)', () => {
  it('declares package-private #aws-sdk-loaders with opt-in condition nested under node', () => {
    const pkg = JSON.parse(
      readFileSync(path.join(pkgDir, 'package.json'), 'utf8'),
    ) as {
      imports?: Record<string, unknown>
    }
    expect(pkg.imports?.['#aws-sdk-loaders']).toEqual({
      types: './src/utils/aws-sdk-loaders.dynamic.ts',
      node: {
        'tanstack-bedrock-bundle-sdk':
          './dist/esm/utils/aws-sdk-loaders.bundle.js',
        default: './dist/esm/utils/aws-sdk-loaders.dynamic.js',
      },
      default: './dist/esm/utils/aws-sdk-loaders.dynamic.js',
    })
  })

  it('loads installed AWS SDK peers through both dynamic and bundle loaders', async () => {
    const [dynRuntime, bundleRuntime, dynCreds, bundleCreds] =
      await Promise.all([
        loadBedrockRuntimeDynamic(),
        loadBedrockRuntimeBundle(),
        loadCredentialProvidersDynamic(),
        loadCredentialProvidersBundle(),
      ])

    expect(typeof dynRuntime.BedrockRuntimeClient).toBe('function')
    expect(typeof bundleRuntime.BedrockRuntimeClient).toBe('function')
    expect(typeof dynCreds.fromNodeProviderChain).toBe('function')
    expect(typeof bundleCreds.fromNodeProviderChain).toBe('function')
  })

  it('formats actionable missing optional peer errors with original cause', () => {
    const cause = new Error('module not found')
    const err = missingOptionalPeerError(
      '@aws-sdk/client-bedrock-runtime',
      cause,
    )
    expect(err.message).toBe(
      '@tanstack/ai-bedrock could not load "@aws-sdk/client-bedrock-runtime". ' +
        'It is an optional peer dependency. Install it: npm install @aws-sdk/client-bedrock-runtime',
    )
    expect(err.cause).toBe(cause)
  })

  it('keeps browser bundles free of optional AWS SDK peer modules', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'bedrock-browser-'))
    try {
      const entry = path.join(tmpDir, 'browser-entry.ts')
      writeFileSync(
        entry,
        [
          `import { BEDROCK_CONVERSE_MODELS, bedrockText, bedrockEmbedding, bedrockRerank } from ${JSON.stringify(srcIndex)}`,
          `import { bedrockByok } from ${JSON.stringify(srcByok)}`,
          'console.log(BEDROCK_CONVERSE_MODELS.length, typeof bedrockText, typeof bedrockEmbedding, typeof bedrockRerank, bedrockByok.id)',
        ].join('\n'),
      )

      const result = await viteBuild({
        root: tmpDir,
        logLevel: 'silent',
        resolve: {
          alias: {
            '#aws-sdk-loaders': dynamicLoader,
          },
        },
        plugins: [
          {
            name: 'forbid-optional-aws-peers',
            resolveId(id) {
              if (
                id === '@aws-sdk/client-bedrock-runtime' ||
                id === '@aws-sdk/credential-providers'
              ) {
                throw new Error(`Unexpected static import of ${id}`)
              }
              return null
            },
          },
        ],
        build: {
          write: false,
          minify: false,
          rollupOptions: { input: entry },
        },
      })

      const modules = collectChunkModules(result)
      expect(hasPeerModule(modules, '@aws-sdk/client-bedrock-runtime')).toBe(
        false,
      )
      expect(hasPeerModule(modules, '@aws-sdk/credential-providers')).toBe(
        false,
      )
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  }, 20_000)

  it('bundles Converse, embedding, and SigV4 peers into a node_modules-free artifact when opted in', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'bedrock-server-'))
    const outDir = path.join(tmpDir, 'dist-no-node-modules')
    try {
      const entry = path.join(tmpDir, 'server-entry.ts')
      writeFileSync(
        entry,
        [
          `import { BedrockConverseTextAdapter, BedrockEmbeddingAdapter, resolveBedrockAuth } from ${JSON.stringify(srcIndex)}`,
          `import { bedrockByok } from ${JSON.stringify(srcByok)}`,
          'class ProbeConverse extends BedrockConverseTextAdapter {',
          '  loadRuntime() { return this.importBedrockRuntime() }',
          '}',
          'class ProbeEmbedding extends BedrockEmbeddingAdapter {',
          '  loadRuntime() { return this.importBedrockRuntime() }',
          '}',
          'async function main() {',
          '  const converse = await new ProbeConverse({ apiKey: "k" }, "us.amazon.nova-pro-v1:0").loadRuntime()',
          '  const embedding = await new ProbeEmbedding({ apiKey: "k" }, "amazon.titan-embed-text-v2:0").loadRuntime()',
          '  const auth = resolveBedrockAuth({ auth: "sigv4", region: "us-east-1" }, "runtime")',
          '  const creds = await auth.credentials()',
          '  console.log(JSON.stringify({',
          '    byok: bedrockByok.id === "bedrock",',
          '    converse: typeof converse.BedrockRuntimeClient === "function",',
          '    embedding: typeof embedding.InvokeModelCommand === "function",',
          '    sigv4: creds.accessKeyId === "AKIA_TEST_BUNDLE" && creds.secretAccessKey === "SECRET_TEST_BUNDLE",',
          '  }))',
          '}',
          'main()',
        ].join('\n'),
      )

      const result = await viteBuild({
        root: tmpDir,
        logLevel: 'silent',
        resolve: {
          alias: {
            '#aws-sdk-loaders': bundleLoader,
          },
        },
        ssr: {
          noExternal: true,
        },
        build: {
          ssr: entry,
          outDir,
          minify: false,
          rolldownOptions: {
            output: {
              entryFileNames: 'bundle.mjs',
              codeSplitting: false,
            },
          },
        },
      })

      const modules = collectChunkModules(result)
      expect(hasPeerModule(modules, '@aws-sdk/client-bedrock-runtime')).toBe(
        true,
      )
      expect(hasPeerModule(modules, '@aws-sdk/credential-providers')).toBe(true)

      const stdout = execFileSync(
        process.execPath,
        [path.join(outDir, 'bundle.mjs')],
        {
          cwd: outDir,
          env: {
            PATH: process.env.PATH,
            AWS_ACCESS_KEY_ID: 'AKIA_TEST_BUNDLE',
            AWS_SECRET_ACCESS_KEY: 'SECRET_TEST_BUNDLE',
          },
          encoding: 'utf8',
        },
      )

      expect(JSON.parse(stdout.trim())).toEqual({
        byok: true,
        converse: true,
        embedding: true,
        sigv4: true,
      })
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  }, 30_000)

  it('resolves emitted #aws-sdk-loaders via package.json imports in Node with no aliases', async () => {
    const tmpPkg = realpathSync(
      mkdtempSync(path.join(os.tmpdir(), 'bedrock-published-imports-')),
    )
    const distDir = path.join(tmpPkg, 'dist')
    try {
      const loaded = await loadConfigFromFile(
        { command: 'build', mode: 'production' },
        path.join(pkgDir, 'vite.config.ts'),
        pkgDir,
      )
      if (!loaded) {
        throw new Error('Failed to load production vite.config.ts')
      }
      await viteBuild({
        ...loaded.config,
        configFile: false,
        root: pkgDir,
        logLevel: 'silent',
        plugins: loaded.config.plugins?.map(stripDtsPlugins),
        build: {
          ...loaded.config.build,
          outDir: distDir,
        },
      })
      copyFileSync(
        path.join(pkgDir, 'package.json'),
        path.join(tmpPkg, 'package.json'),
      )

      const emittedImporters = [
        path.join(distDir, 'esm/adapters/converse-text.js'),
        path.join(distDir, 'esm/adapters/embedding.js'),
        path.join(distDir, 'esm/utils/auth.js'),
      ]
      for (const file of emittedImporters) {
        expect(statSync(file).isFile()).toBe(true)
        expect(readFileSync(file, 'utf8')).toMatch(
          /from\s+['"]#aws-sdk-loaders['"]/,
        )
      }

      const resolveWithConditions = (conditions: Array<string>): string => {
        const args = [
          ...conditions.flatMap((c) => ['--conditions', c]),
          '--input-type=module',
          '-e',
          `console.log(import.meta.resolve('#aws-sdk-loaders'))`,
        ]
        const resolvedUrl = execFileSync(process.execPath, args, {
          cwd: tmpPkg,
          encoding: 'utf8',
        }).trim()
        return fileURLToPath(resolvedUrl)
      }

      const defaultTarget = resolveWithConditions([])
      const expectedDynamic = path.join(
        distDir,
        'esm/utils/aws-sdk-loaders.dynamic.js',
      )
      expect(defaultTarget).toBe(expectedDynamic)
      expect(statSync(defaultTarget).isFile()).toBe(true)

      const optInTarget = resolveWithConditions(['tanstack-bedrock-bundle-sdk'])
      const expectedBundle = path.join(
        distDir,
        'esm/utils/aws-sdk-loaders.bundle.js',
      )
      expect(optInTarget).toBe(expectedBundle)
      expect(statSync(optInTarget).isFile()).toBe(true)
    } finally {
      rmSync(tmpPkg, { recursive: true, force: true })
    }
  }, 30_000)
})
