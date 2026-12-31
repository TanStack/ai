import { describe, expect, it } from 'vitest'
import {
  buildAnthropicProviderOptionsType,
  buildProviderSupportsBody,
} from './provider-supports'
import type { CatalogModel } from './catalog'
import type { SyncedProvider } from './provider-supports'

function model(overrides: Partial<CatalogModel> = {}): CatalogModel {
  return {
    rawId: 'model-a',
    activity: 'chat',
    firstSeenAt: 1,
    deprecatedAt: null,
    contextWindow: null,
    maxOutput: null,
    modalities: { input: ['text'], output: ['text'] },
    capabilities: null,
    reasoning: null,
    serverTools: null,
    aliasOf: null,
    firstParty: true,
    ...overrides,
  }
}

const body = (provider: SyncedProvider, overrides: Partial<CatalogModel>) =>
  buildProviderSupportsBody({
    provider,
    model: model(overrides),
    inputModalities: ['text'],
  })

describe('buildProviderSupportsBody', () => {
  it('writes only the server tools the row states, as adapter tool kinds', () => {
    const openai = body('openai', {
      capabilities: { tools: true, structured_outputs: true },
      serverTools: ['web_search', 'computer', 'tool_search'],
    })
    expect(openai).toContain(
      "tools: ['web_search', 'computer_use', 'computer'],",
    )
    expect(openai).toContain(
      "features: ['streaming', 'function_calling', 'structured_outputs'],",
    )

    expect(
      body('anthropic', {
        serverTools: [
          'web_search_20250305',
          'web_search_20260209',
          'computer_20251124',
          'mcp_toolset',
        ],
      }),
    ).toContain("tools: ['web_search', 'computer', 'computer_use_20251124'],")

    expect(
      body('gemini', {
        serverTools: ['googleSearch', 'urlContext', 'mcpServer'],
      }),
    ).toContain("tools: ['google_search', 'url_context'],")
  })

  it('writes no tools when the row does not state them', () => {
    for (const provider of ['openai', 'anthropic', 'gemini', 'grok'] as const) {
      expect(body(provider, { capabilities: { tools: true } })).toContain(
        'tools: [],',
      )
    }
  })

  it('claims reasoning from the model, never from an endpoint parameter', () => {
    const endpointOnly = {
      capabilities: { tools: true, reasoning_effort: true },
    }
    expect(body('mistral', endpointOnly)).toContain(
      "features: ['streaming', 'tools'],",
    )
    expect(body('grok', endpointOnly)).toContain(
      "capabilities: ['tool_calling'],",
    )
    expect(body('gemini', endpointOnly)).not.toContain('thinking')

    const reasoning = {
      reasoning: { mode: 'effort' as const, mandatory: false },
    }
    expect(body('mistral', reasoning)).toContain("'reasoning'")
    expect(body('gemini', reasoning)).toContain("capabilities: ['thinking'],")
  })

  it('writes Groq features and no hosted tools', () => {
    const groq = body('groq', {
      capabilities: { tools: true, structured_outputs: true },
      serverTools: ['browser_search'],
    })
    expect(groq).toContain(
      "features: ['streaming', 'tools', 'json_object', 'json_schema'],",
    )
    expect(groq).toContain('tools: [] as const')
    expect(groq).not.toContain('browser_search')
  })

  it('writes BytePlus output from an allow-list, and no structured outputs', () => {
    const byteplus = body('byteplus', {
      modalities: { input: ['text'], output: ['text', "x'] }, evil: ['"] },
      capabilities: { tools: true, reasoning: true, structured_outputs: true },
    })
    expect(byteplus).toContain("output: ['text'],")
    expect(byteplus).toContain("capabilities: ['reasoning', 'tool_calling'],")
    expect(byteplus).not.toContain('evil')
    expect(byteplus).not.toContain('structured_outputs')
  })
})

describe('buildAnthropicProviderOptionsType', () => {
  it('uses max_tokens when no sampling flag is true', () => {
    const type = buildAnthropicProviderOptionsType(
      model({ capabilities: { temperature: false, reasoning: true } }),
    )
    expect(type).toContain('AnthropicCacheControlOptions')
    expect(type).toContain('AnthropicMaxTokensOptions')
    expect(type).not.toMatch(/Sampling|Thinking|OutputConfig|Effort/)
  })

  it('omits sampling even when temperature is true', () => {
    const type = buildAnthropicProviderOptionsType(
      model({ capabilities: { temperature: true } }),
    )
    expect(type).toContain('AnthropicMaxTokensOptions')
    expect(type).not.toContain('AnthropicSamplingOptions')
  })
})
