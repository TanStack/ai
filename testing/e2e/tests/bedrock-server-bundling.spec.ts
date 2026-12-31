import { spawnSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { build as viteBuild } from 'vite'

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url))
const aiPkgDir = path.join(repoRoot, 'packages/ai')
const bedrockPkgDir = path.join(repoRoot, 'packages/ai-bedrock')

const serverEntrySource = `
import http2 from 'node:http2'
import { embed } from '@tanstack/ai'
import { bedrockEmbedding } from '@tanstack/ai-bedrock'

const sessions = new Set()
const capturedAuth = []
const server = http2.createServer()

server.on('session', (session) => {
  sessions.add(session)
  session.on('close', () => sessions.delete(session))
})

server.on('stream', (stream, headers) => {
  capturedAuth.push(String(headers['authorization'] ?? ''))
  stream.on('data', () => {})
  stream.on('end', () => {
    const body = JSON.stringify({
      embedding: [0.25, -0.5],
      inputTextTokenCount: 2,
    })
    stream.respond({ ':status': 200, 'content-type': 'application/json' })
    stream.end(body)
  })
})

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))

try {
  const address = server.address()
  const baseURL = \`http://127.0.0.1:\${address.port}\`
  const result = await embed({
    adapter: bedrockEmbedding('amazon.titan-embed-text-v2:0', {
      baseURL,
      auth: 'sigv4',
      region: 'us-east-1',
    }),
    input: 'hello',
  })

  console.log(
    JSON.stringify({
      vector: result.embeddings[0]?.vector ?? [],
      signedWithFakeKey:
        capturedAuth.length === 1 &&
        capturedAuth[0].includes('Credential=AKIA_E2E_BUNDLE/'),
    }),
  )
} finally {
  for (const session of sessions) {
    session.destroy()
  }
  await new Promise((resolve) => server.close(resolve))
}
`

test('bedrock standalone server bundle runs signed embedding without node_modules', async () => {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'bedrock-e2e-bundle-'))
  const appDir = path.join(tmpRoot, 'app')
  const runtimeDir = path.join(tmpRoot, 'runtime-no-node-modules')

  try {
    mkdirSync(path.join(appDir, 'node_modules/@tanstack'), { recursive: true })
    mkdirSync(runtimeDir, { recursive: true })
    writeFileSync(
      path.join(appDir, 'package.json'),
      JSON.stringify({
        name: 'bedrock-e2e-app',
        type: 'module',
        private: true,
      }),
    )
    symlinkSync(aiPkgDir, path.join(appDir, 'node_modules/@tanstack/ai'))
    symlinkSync(
      bedrockPkgDir,
      path.join(appDir, 'node_modules/@tanstack/ai-bedrock'),
    )

    const serverEntry = path.join(appDir, 'server-entry.mjs')
    writeFileSync(serverEntry, serverEntrySource)

    await viteBuild({
      configFile: false,
      root: appDir,
      logLevel: 'silent',
      ssr: {
        noExternal: true,
        resolve: {
          conditions: ['node', 'tanstack-bedrock-bundle-sdk'],
        },
      },
      build: {
        ssr: serverEntry,
        outDir: runtimeDir,
        minify: false,
        rolldownOptions: {
          output: {
            entryFileNames: 'server.mjs',
            codeSplitting: false,
          },
        },
      },
    })

    const run = spawnSync(
      process.execPath,
      [path.join(runtimeDir, 'server.mjs')],
      {
        cwd: runtimeDir,
        env: {
          PATH: process.env.PATH,
          AWS_ACCESS_KEY_ID: 'AKIA_E2E_BUNDLE',
          AWS_SECRET_ACCESS_KEY: 'SECRET_E2E_BUNDLE',
          AWS_EC2_METADATA_DISABLED: 'true',
        },
        encoding: 'utf8',
        timeout: 20_000,
      },
    )

    expect(run.error).toBeUndefined()
    expect(run.status, run.stderr).toBe(0)
    expect(JSON.parse(run.stdout.trim())).toEqual({
      vector: [0.25, -0.5],
      signedWithFakeKey: true,
    })
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true })
  }
})
