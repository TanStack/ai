import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { expect, it } from 'vitest'
import * as committed from '../../packages/ai-openrouter/src/model-meta'
import { models } from '../openrouter.models'

it('generates reasoning for catalog chat models and keeps existing shapes', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'openrouter-model-meta-'))
  const meta = join(cwd, 'packages/ai-openrouter/src/model-meta.ts')
  const converter = fileURLToPath(
    new URL('../convert-openrouter-models.ts', import.meta.url),
  )

  try {
    mkdirSync(dirname(meta), { recursive: true })
    execFileSync(
      process.execPath,
      ['--import', import.meta.resolve('tsx'), converter],
      {
        cwd,
        stdio: ['ignore', 'ignore', 'pipe'],
      },
    )

    const generated: typeof committed = await import(
      /* @vite-ignore */ pathToFileURL(meta).href
    )
    const chatModels = new Set<string>(generated.OPENROUTER_CHAT_MODELS)
    const reasoning = generated.OPENROUTER_MODEL_REASONING
    const missing = models.filter(
      ({ id, reasoning: catalog }) =>
        chatModels.has(id) &&
        catalog?.supported_efforts?.length &&
        !Object.hasOwn(reasoning, id),
    )
    expect(missing.map(({ id }) => id)).toEqual([])

    for (const [id, shape] of Object.entries(
      committed.OPENROUTER_MODEL_REASONING,
    )) {
      if (chatModels.has(id)) expect(reasoning[id], id).toEqual(shape)
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})
