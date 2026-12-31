import { describe, expect, it } from 'vitest'
import { applyChatModelCatalogInserts, insertConstants } from './native-insert'

const STUB = `const FOO = {
  id: 'claude-foo',
  supports: { input: ['text'], tools: [] },
  max_output_tokens: 1000,
}

export const ANTHROPIC_MODELS = [
  FOO.id,
] as const

export type AnthropicChatModelProviderOptionsByName = {
  [FOO.id]: AnthropicSamplingOptions
}

export type AnthropicChatModelToolCapabilitiesByName = {
  [FOO.id]: typeof FOO.supports.tools
}

export type AnthropicModelInputModalitiesByName = {
  [FOO.id]: typeof FOO.supports.input
}

export const ANTHROPIC_MODEL_INPUT_MODALITIES: Readonly<
  Record<string, ReadonlyArray<Modality>>
> = {
  [FOO.id]: FOO.supports.input,
} satisfies AnthropicModelInputModalitiesByName

const ANTHROPIC_MODEL_MAX_OUTPUT_TOKENS: Record<string, number> = {
  [FOO.id]: FOO.max_output_tokens,
}

export const ANTHROPIC_COMBINED_TOOLS_AND_SCHEMA_MODELS = new Set<string>([
  FOO.id,
])

export const ANTHROPIC_MODELS_REJECTING_SAMPLING: ReadonlySet<string> = new Set(
  [
    FOO.id,
  ],
)
`

const ANTHROPIC_CONFIG = {
  chatArrayName: 'ANTHROPIC_MODELS',
  arrayRef: '.id' as const,
  providerOptionsTypeName: 'AnthropicChatModelProviderOptionsByName',
  inputModalitiesTypeName: 'AnthropicModelInputModalitiesByName',
  toolCapabilitiesTypeName: 'AnthropicChatModelToolCapabilitiesByName',
  maxOutputTokensMapName: 'ANTHROPIC_MODEL_MAX_OUTPUT_TOKENS',
  combinedToolsAndSchemaSetName: 'ANTHROPIC_COMBINED_TOOLS_AND_SCHEMA_MODELS',
  providerOptionsIsMappedType: false,
}

describe('applyChatModelCatalogInserts', () => {
  it('writes the tool-capabilities row for a new Anthropic model', () => {
    const result = applyChatModelCatalogInserts(STUB, ANTHROPIC_CONFIG, [
      {
        constName: 'CLAUDE_FABLE_5_1',
        providerOptionsEntry:
          'AnthropicToolChoiceOptions & AnthropicMaxTokensOptions',
        hasMaxOutputTokens: true,
        acceptsCombinedToolsAndSchema: true,
      },
    ])

    expect(result).toContain('CLAUDE_FABLE_5_1.id,')
    expect(result).toContain(
      '[CLAUDE_FABLE_5_1.id]: typeof CLAUDE_FABLE_5_1.supports.tools',
    )
    expect(result).toContain(
      '[CLAUDE_FABLE_5_1.id]: typeof CLAUDE_FABLE_5_1.supports.input',
    )
    expect(result).toContain(
      '[CLAUDE_FABLE_5_1.id]: AnthropicToolChoiceOptions & AnthropicMaxTokensOptions',
    )
    expect(result).toContain(
      '[CLAUDE_FABLE_5_1.id]: CLAUDE_FABLE_5_1.max_output_tokens,',
    )
    expect(result).toContain(
      'export const ANTHROPIC_COMBINED_TOOLS_AND_SCHEMA_MODELS = new Set<string>([\n  CLAUDE_FABLE_5_1.id,',
    )
  })

  it('keeps the reasoning maps as they are', () => {
    const reasoning = `
const ANTHROPIC_REASONING = {
  [FOO.id]: FOO.reasoning,
}

export type AnthropicModelReasoningByName = {
  [K in keyof typeof ANTHROPIC_REASONING]: ModelReasoningCapability<
    (typeof ANTHROPIC_REASONING)[K]
  >
}

export const ANTHROPIC_MODEL_REASONING: Readonly<
  Record<string, ModelReasoning>
> = ANTHROPIC_REASONING
`
    const result = applyChatModelCatalogInserts(
      STUB + reasoning,
      ANTHROPIC_CONFIG,
      [
        {
          constName: 'CLAUDE_FABLE_5_1',
          providerOptionsEntry: 'AnthropicMaxTokensOptions',
          hasMaxOutputTokens: true,
          acceptsCombinedToolsAndSchema: true,
        },
      ],
    )

    expect(result.endsWith(reasoning)).toBe(true)
  })

  it('adds only a model with no sampling options to the rejecting set', () => {
    const model = { hasMaxOutputTokens: true }
    const result = applyChatModelCatalogInserts(
      STUB,
      {
        ...ANTHROPIC_CONFIG,
        samplingRejectingSetName: 'ANTHROPIC_MODELS_REJECTING_SAMPLING',
      },
      [
        {
          ...model,
          constName: 'CLAUDE_MYTHOS_5',
          providerOptionsEntry: 'AnthropicMaxTokensOptions',
        },
        {
          ...model,
          constName: 'CLAUDE_OPUS_4_6',
          providerOptionsEntry: 'AnthropicSamplingOptions',
        },
      ],
    )

    const set = result.slice(
      result.indexOf('ANTHROPIC_MODELS_REJECTING_SAMPLING'),
    )
    expect(set).toContain('  [\n  CLAUDE_MYTHOS_5.id,')
    expect(set).not.toContain('CLAUDE_OPUS_4_6')
  })

  it('leaves a -fast Anthropic model out of the combined set', () => {
    const result = applyChatModelCatalogInserts(STUB, ANTHROPIC_CONFIG, [
      {
        constName: 'CLAUDE_OPUS_5_FAST',
        providerOptionsEntry: 'AnthropicSamplingOptions',
        hasMaxOutputTokens: true,
        acceptsCombinedToolsAndSchema: false,
      },
    ])

    expect(result).toContain('CLAUDE_OPUS_5_FAST.id,')
    const set = result.slice(
      result.indexOf('ANTHROPIC_COMBINED_TOOLS_AND_SCHEMA_MODELS'),
    )
    expect(set).not.toContain('CLAUDE_OPUS_5_FAST')
  })

  it('writes the tool-capabilities row for OpenAI and Gemini (.name refs)', () => {
    const openaiStub = `export const OPENAI_CHAT_MODELS = [
  GPT5.name,
] as const

export type OpenAIChatModelProviderOptionsByName = {
  [GPT5.name]: OpenAIBaseOptions
}

export type OpenAIChatModelToolCapabilitiesByName = {
  [GPT5.name]: typeof GPT5.supports.tools
}

export type OpenAIModelInputModalitiesByName = {
  [GPT5.name]: typeof GPT5.supports.input
}
`
    const result = applyChatModelCatalogInserts(
      openaiStub,
      {
        chatArrayName: 'OPENAI_CHAT_MODELS',
        arrayRef: '.name',
        providerOptionsTypeName: 'OpenAIChatModelProviderOptionsByName',
        inputModalitiesTypeName: 'OpenAIModelInputModalitiesByName',
        toolCapabilitiesTypeName: 'OpenAIChatModelToolCapabilitiesByName',
        providerOptionsIsMappedType: false,
      },
      [
        {
          constName: 'GPT6',
          providerOptionsEntry: 'OpenAIBaseOptions',
          hasMaxOutputTokens: false,
        },
      ],
    )

    expect(result).toContain('[GPT6.name]: typeof GPT6.supports.tools')
    expect(result).toContain('GPT6.name,')
    // This stub has no runtime input-modalities map, so none is written.
    expect(result).not.toContain('GPT6.supports.input,')
  })

  it('writes the input-modalities row into the type map and the runtime map', () => {
    const result = applyChatModelCatalogInserts(STUB, ANTHROPIC_CONFIG, [
      {
        constName: 'CLAUDE_FABLE_5_1',
        providerOptionsEntry: 'AnthropicSamplingOptions',
        hasMaxOutputTokens: true,
      },
    ])

    expect(result).toContain(`> = {
  [FOO.id]: FOO.supports.input,
  [CLAUDE_FABLE_5_1.id]: CLAUDE_FABLE_5_1.supports.input,
} satisfies AnthropicModelInputModalitiesByName`)
  })

  it('throws when a type map is missing, so no constant is left unreferenced', () => {
    expect(() =>
      applyChatModelCatalogInserts(
        STUB.replace('AnthropicModelInputModalitiesByName', 'Renamed'),
        ANTHROPIC_CONFIG,
        [
          {
            constName: 'CLAUDE_NEW',
            providerOptionsEntry: 'AnthropicSamplingOptions',
            hasMaxOutputTokens: false,
          },
        ],
      ),
    ).toThrow("Could not find type map 'AnthropicModelInputModalitiesByName'")
  })

  it('writes the tool-capabilities row into the runtime map', () => {
    const stub = `${STUB}
export const ANTHROPIC_MODEL_TOOLS: Readonly<
  Record<string, ReadonlyArray<string>>
> = {
  [FOO.id]: FOO.supports.tools,
} satisfies AnthropicChatModelToolCapabilitiesByName
`
    const result = applyChatModelCatalogInserts(stub, ANTHROPIC_CONFIG, [
      {
        constName: 'CLAUDE_FABLE_5_1',
        providerOptionsEntry: 'AnthropicSamplingOptions',
        hasMaxOutputTokens: true,
      },
    ])

    expect(result).toContain(`> = {
  [FOO.id]: FOO.supports.tools,
  [CLAUDE_FABLE_5_1.id]: CLAUDE_FABLE_5_1.supports.tools,
} satisfies AnthropicChatModelToolCapabilitiesByName`)
  })

  it('adds a reasoning model to the reasoning map', () => {
    const stub = `export const OPENAI_CHAT_MODELS = [
  FOO.name,
] as const

export type OpenAIModelInputModalitiesByName = {
  [FOO.name]: typeof FOO.supports.input
}

const OPENAI_REASONING = {
  [FOO.name]: FOO.reasoning,
}
`
    const result = applyChatModelCatalogInserts(
      stub,
      {
        chatArrayName: 'OPENAI_CHAT_MODELS',
        arrayRef: '.name',
        providerOptionsTypeName: 'OpenAIChatModelProviderOptionsByName',
        inputModalitiesTypeName: 'OpenAIModelInputModalitiesByName',
        reasoningMapName: 'OPENAI_REASONING',
        providerOptionsIsMappedType: true,
      },
      [
        {
          constName: 'GPT_9',
          providerOptionsEntry: '',
          hasMaxOutputTokens: false,
          reasons: true,
        },
        {
          constName: 'GPT_9_MINI',
          providerOptionsEntry: '',
          hasMaxOutputTokens: false,
        },
      ],
    )
    expect(result).toContain(
      '  [FOO.name]: FOO.reasoning,\n  [GPT_9.name]: GPT_9.reasoning,\n}',
    )
    expect(result).not.toContain('GPT_9_MINI.reasoning')
  })
})

describe('insertConstants', () => {
  it('keeps the JSDoc of the first export on that export', () => {
    const stub = `const OLD = { name: 'old' }

/**
 * All supported chat model identifiers.
 */
export const CHAT_MODELS = [OLD.name] as const
`
    const result = insertConstants(stub, [`const NEW = { name: 'new' }`])
    expect(result).toContain(
      `const NEW = { name: 'new' }\n\n/**\n * All supported chat model identifiers.\n */\nexport const CHAT_MODELS`,
    )
    expect(result.indexOf('const OLD')).toBeLessThan(
      result.indexOf('const NEW'),
    )
  })

  it('inserts right before the export when it has no JSDoc', () => {
    const result = insertConstants(`const A = 1\n\nexport const B = 2\n`, [
      'const C = 3',
    ])
    expect(result).toBe(`const A = 1\n\nconst C = 3\n\nexport const B = 2\n`)
  })
})
