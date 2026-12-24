import { describe, expect, it } from 'vitest'
import {
  codeExecutionTool,
  computerUseTool,
  fileSearchTool,
  googleMapsTool,
  googleSearchRetrievalTool,
  googleSearchTool,
  urlContextTool,
} from '../src/tools'
import { computerArgs, computerReplay } from '../src/tools/portable-computer'
import { convertToolsToProviderFormat } from '../src/tools/tool-converter'
import { DuplicateToolNameError } from '@tanstack/ai'
import type { Tool } from '@tanstack/ai'

function isRoundTrippedTool(value: unknown): value is Tool {
  return (
    typeof value === 'object' &&
    value !== null &&
    'name' in value &&
    typeof value.name === 'string' &&
    'description' in value &&
    typeof value.description === 'string'
  )
}

const PROVIDER_TOOL_NAMES = [
  'code_execution',
  'computer_use',
  'file_search',
  'google_maps',
  'google_search',
  'google_search_retrieval',
  'url_context',
] as const

const FACTORY_CASES = [
  {
    name: 'code_execution',
    kind: 'gemini.code_execution',
    tool: codeExecutionTool(),
    wire: { codeExecution: {} },
  },
  {
    name: 'computer_use',
    kind: 'gemini.computer_use',
    tool: computerUseTool({}),
    wire: { computerUse: {} },
  },
  {
    name: 'file_search',
    kind: 'gemini.file_search',
    tool: fileSearchTool({ fileSearchStoreNames: [] }),
    wire: { fileSearch: { fileSearchStoreNames: [] } },
  },
  {
    name: 'google_maps',
    kind: 'gemini.google_maps',
    tool: googleMapsTool(),
    wire: { googleMaps: {} },
  },
  {
    name: 'google_search',
    kind: 'gemini.google_search',
    tool: googleSearchTool(),
    wire: { googleSearch: {} },
  },
  {
    name: 'google_search_retrieval',
    kind: 'gemini.google_search_retrieval',
    tool: googleSearchRetrievalTool(),
    wire: { googleSearchRetrieval: {} },
  },
  {
    name: 'url_context',
    kind: 'gemini.url_context',
    tool: urlContextTool(),
    wire: { urlContext: {} },
  },
] as const

describe('Gemini provider tool dispatch', () => {
  it.each(PROVIDER_TOOL_NAMES)(
    'keeps an ordinary function named %s as a function declaration',
    (name) => {
      const inputSchema = {
        type: 'object',
        properties: {
          query: { type: 'string' },
          unit: { const: 'celsius' },
        },
        required: ['query', 'unit'],
      }
      const [converted] = convertToolsToProviderFormat([
        {
          name,
          description: 'Run an application function',
          inputSchema,
        } satisfies Tool,
      ])

      expect(converted).toEqual({
        functionDeclarations: [
          {
            name,
            description: 'Run an application function',
            parametersJsonSchema: inputSchema,
          },
        ],
      })
    },
  )

  it.each(FACTORY_CASES)(
    'converts $name to the native wire shape',
    ({ kind, tool, wire }) => {
      expect(tool.metadata).toMatchObject({ __kind: kind })
      const [converted] = convertToolsToProviderFormat([tool])
      expect(converted).toEqual(wire)
      expect(JSON.stringify(converted)).not.toContain('__kind')
    },
  )

  it('throws when a factory tool and a custom tool share a name', () => {
    expect(() =>
      convertToolsToProviderFormat([
        googleSearchTool(),
        {
          name: 'google_search',
          description: 'Search application data',
          inputSchema: {
            type: 'object',
            properties: { query: { type: 'string' } },
            required: ['query'],
          },
        } satisfies Tool,
      ]),
    ).toThrow(DuplicateToolNameError)
  })

  it('keeps provider identity through a plain-data round trip', () => {
    const parsed: unknown = JSON.parse(JSON.stringify(googleSearchTool()))
    if (!isRoundTrippedTool(parsed)) {
      throw new Error('round-tripped tool is not a Tool-shaped object')
    }

    expect(convertToolsToProviderFormat([parsed])).toEqual([
      { googleSearch: {} },
    ])
  })
})

describe('portable computer tool', () => {
  const computer = {
    name: 'computer',
    description: 'Control the page',
    metadata: {
      __kind: 'computer_use',
      environment: 'browser',
      display: { width: 100, height: 50 },
      capabilities: { zoom: false, cursorPosition: false },
    },
  }
  it('only enables built-in navigation on a driver with navigation', () => {
    expect(convertToolsToProviderFormat([computer])).toEqual([
      {
        computerUse: {
          environment: 'ENVIRONMENT_BROWSER',
          excludedPredefinedFunctions: ['navigate'],
        },
      },
    ])
    expect(
      convertToolsToProviderFormat([
        computer,
        {
          name: 'navigate',
          description: 'Go',
          metadata: { __kind: 'computer_navigate' },
        },
      ]),
    ).toEqual([{ computerUse: { environment: 'ENVIRONMENT_BROWSER' } }])
  })
  it('rejects ambiguous names and duplicate computer tools', () => {
    expect(() =>
      convertToolsToProviderFormat([
        computer,
        { name: 'click', description: 'App click' },
      ]),
    ).toThrow(/reserves/)
    expect(() =>
      convertToolsToProviderFormat([computer, computerUseTool({})]),
    ).toThrow(/only one computer/)
  })
})

describe('Gemini computer calls', () => {
  it('keeps ordinary tool arguments and wraps only native actions', () => {
    expect(computerArgs(undefined, '{"x":1}')).toBe('{"x":1}')
    expect(computerReplay({ action: 'click' })).toBeUndefined()
    expect(
      computerReplay({ action: { type: 'gemini', name: 'click', args: [] } }),
    ).toBeUndefined()
    const args = { safety_decision: { decision: 'require_confirmation' } }
    const input = JSON.parse(computerArgs('click', JSON.stringify(args)))
    expect(input.pending_safety_checks).toEqual([
      {
        id: 'gemini-confirmation',
        code: 'require_confirmation',
        message: 'Approve this Gemini computer action.',
      },
    ])
    expect(computerReplay(input)).toEqual({ name: 'click', args })
  })

  it('runs allowed and regular decisions without a safety check', () => {
    for (const decision of ['allowed', 'regular']) {
      const input = JSON.parse(
        computerArgs(
          'click',
          JSON.stringify({ x: 1, safety_decision: { decision } }),
        ),
      )
      expect(input.pending_safety_checks).toBeUndefined()
      expect(input.action).toMatchObject({ type: 'gemini', name: 'click' })
    }
  })

  it('rejects malformed arguments and unknown safety decisions', () => {
    expect(computerArgs('click', '{"a":')).toBe('{"a":')
    expect(() => computerArgs('click', '[]')).toThrow('Invalid Gemini')
    for (const safety_decision of [null, {}, { decision: 'nope' }]) {
      expect(() =>
        computerArgs('click', JSON.stringify({ safety_decision })),
      ).toThrow('Unrecognized Gemini safety decision')
    }
    for (const decision of ['blocked', 'block']) {
      expect(() =>
        computerArgs(
          'click',
          JSON.stringify({ safety_decision: { decision } }),
        ),
      ).toThrow('Gemini blocked this computer action')
    }
  })
})
