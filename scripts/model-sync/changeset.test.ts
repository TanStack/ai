import { describe, expect, it } from 'vitest'
import { buildChangesetContent } from '../sync-provider-models'

describe('model sync changeset', () => {
  it('names only the gateways in a gateway-only sync', () => {
    const packages = new Set([
      '@tanstack/ai-vercel-gateway',
      '@tanstack/ai-openrouter',
      '@tanstack/ai-neon',
      '@tanstack/ai-llmgateway',
    ])

    expect(buildChangesetContent(packages)).toBe(`---
'@tanstack/ai-llmgateway': patch
'@tanstack/ai-neon': patch
'@tanstack/ai-openrouter': patch
'@tanstack/ai-vercel-gateway': patch
---

Update model metadata from LLM Gateway, Neon AI Gateway, OpenRouter, and Vercel AI Gateway
`)
  })

  it('keeps the modelschemas attribution for native models', () => {
    const packages = new Set(['@tanstack/ai-gemini', '@tanstack/ai-openai'])
    expect(buildChangesetContent(packages)).toContain(
      '\nUpdate model metadata from modelschemas\n',
    )
  })

  it('names modelschemas once for a mixed sync', () => {
    const packages = new Set([
      '@tanstack/ai-anthropic',
      '@tanstack/ai-neon',
      '@tanstack/ai-elevenlabs',
    ])
    expect(buildChangesetContent(packages)).toContain(
      '\nUpdate model metadata from modelschemas and Neon AI Gateway\n',
    )
  })

  it('rejects a package with no catalog name', () => {
    expect(() =>
      buildChangesetContent(new Set(['@tanstack/ai-lovable'])),
    ).toThrow('No catalog name for @tanstack/ai-lovable')
  })
})
