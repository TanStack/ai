/**
 * Per-model type-safety tests for Gemini provider tools.
 *
 * Positive cases: each supported (model, tool) pair compiles cleanly.
 * Negative cases: unsupported (model, tool) pairs produce a `@ts-expect-error`.
 */
import { beforeAll, describe, it } from 'vitest'
import { z } from 'zod'
import { Environment } from '@google/genai'
import { brandProviderTool, toolDefinition } from '@tanstack/ai'
import { geminiText } from '../src'
import {
  codeExecutionTool,
  computerUseTool,
  fileSearchTool,
  googleMapsTool,
  googleSearchRetrievalTool,
  googleSearchTool,
  urlContextTool,
} from '../src/tools'
import type { ProviderTool } from '@tanstack/ai'
import type { TextActivityOptions } from '@tanstack/ai/adapters'

// Helper — keeps each `it` body to one call (test-hygiene Rule 1).
function typedTools<TAdapter extends ReturnType<typeof geminiText>>(
  adapter: TAdapter,
  tools: TextActivityOptions<TAdapter, undefined, true>['tools'],
) {
  return { adapter, tools }
}

// Set a dummy API key so adapter construction does not throw at runtime.
// These tests only exercise compile-time type gating; no network calls are made.
beforeAll(() => {
  process.env['GOOGLE_API_KEY'] = 'sk-test-dummy'
})

// Minimal user tool — always assignable regardless of model.
const userTool = toolDefinition({
  name: 'echo',
  description: 'echoes input',
  inputSchema: z.object({ msg: z.string() }),
}).server(async ({ msg }) => msg)

describe('Gemini per-model tool gating', () => {
  it('checks portable computer use against the same model capability', () => {
    const computer = brandProviderTool<ProviderTool<string, 'computer'>>({
      name: 'computer',
      description: 'Control the page',
    })
    typedTools(geminiText('gemini-4-hydrogen'), [computer])
    typedTools(geminiText('gemini-2.5-flash'), [
      // @ts-expect-error - this model does not offer computer use
      computer,
    ])
  })

  it('gemini-3.8-flash accepts the Gemini 3.7 Flash tool set', () => {
    const adapter = geminiText('gemini-3.8-flash')
    typedTools(adapter, [
      userTool,
      codeExecutionTool(),
      fileSearchTool({ fileSearchStoreNames: [] }),
      googleSearchTool(),
      googleMapsTool(),
      urlContextTool(),
      computerUseTool({
        environment: Environment.ENVIRONMENT_BROWSER,
        excludedPredefinedFunctions: [],
      }),
      // @ts-expect-error - gemini-3.8-flash does not support google_search_retrieval
      googleSearchRetrievalTool(),
    ])
  })

  it('gemini-3.1-pro-preview accepts code_execution, file_search, google_search, url_context', () => {
    const adapter = geminiText('gemini-3.1-pro-preview')
    const fileSearchConfig: Parameters<typeof fileSearchTool>[0] = {
      fileSearchStoreNames: [],
    }
    typedTools(adapter, [
      userTool,
      codeExecutionTool(),
      fileSearchTool(fileSearchConfig),
      googleSearchTool(),
      urlContextTool(),
      // @ts-expect-error - gemini-3.1-pro-preview does not support computer_use
      computerUseTool({
        environment: Environment.ENVIRONMENT_BROWSER,
        excludedPredefinedFunctions: [],
      }),
      // @ts-expect-error - gemini-3.1-pro-preview does not support google_maps
      googleMapsTool(),
      // @ts-expect-error - gemini-3.1-pro-preview does not support google_search_retrieval
      googleSearchRetrievalTool(),
    ])
  })

  it('gemini-2.5-flash-lite accepts code_execution, google_maps, google_search, url_context but rejects file_search', () => {
    const adapter = geminiText('gemini-2.5-flash-lite')
    typedTools(adapter, [
      userTool,
      codeExecutionTool(),
      googleMapsTool(),
      googleSearchTool(),
      urlContextTool(),
      // @ts-expect-error - gemini-2.5-flash-lite does not support file_search
      fileSearchTool({ fileSearchStoreNames: [] }),
      // @ts-expect-error - gemini-2.5-flash-lite does not support computer_use
      computerUseTool({
        environment: Environment.ENVIRONMENT_BROWSER,
        excludedPredefinedFunctions: [],
      }),
      // @ts-expect-error - gemini-2.5-flash-lite does not support google_search_retrieval
      googleSearchRetrievalTool(),
    ])
  })

  it('gemini-3.1-flash-lite (stable) accepts the same tool set as the preview id', () => {
    const adapter = geminiText('gemini-3.1-flash-lite')
    typedTools(adapter, [
      userTool,
      codeExecutionTool(),
      fileSearchTool({ fileSearchStoreNames: [] }),
      googleSearchTool(),
      urlContextTool(),
      // @ts-expect-error - gemini-3.1-flash-lite does not support google_maps
      googleMapsTool(),
      // @ts-expect-error - gemini-3.1-flash-lite does not support google_search_retrieval
      googleSearchRetrievalTool(),
    ])
  })

  it('gemini-3.7-flash accepts code_execution, file_search, google_search, google_maps, url_context, computer_use', () => {
    const adapter = geminiText('gemini-3.7-flash')
    typedTools(adapter, [
      userTool,
      codeExecutionTool(),
      fileSearchTool({ fileSearchStoreNames: [] }),
      googleSearchTool(),
      googleMapsTool(),
      urlContextTool(),
      computerUseTool({
        environment: Environment.ENVIRONMENT_BROWSER,
        excludedPredefinedFunctions: [],
      }),
      // @ts-expect-error - gemini-3.7-flash does not support google_search_retrieval
      googleSearchRetrievalTool(),
    ])
  })

  it('gemini-3.6-flash accepts code_execution, file_search, google_search, google_maps, url_context, computer_use', () => {
    const adapter = geminiText('gemini-3.6-flash')
    typedTools(adapter, [
      userTool,
      codeExecutionTool(),
      fileSearchTool({ fileSearchStoreNames: [] }),
      googleSearchTool(),
      googleMapsTool(),
      urlContextTool(),
      computerUseTool({
        environment: Environment.ENVIRONMENT_BROWSER,
        excludedPredefinedFunctions: [],
      }),
      // @ts-expect-error - gemini-3.6-flash does not support google_search_retrieval
      googleSearchRetrievalTool(),
    ])
  })

  it('gemini-3.5-flash accepts code_execution, file_search, google_search, google_maps, url_context, computer_use', () => {
    const adapter = geminiText('gemini-3.5-flash')
    typedTools(adapter, [
      userTool,
      codeExecutionTool(),
      fileSearchTool({ fileSearchStoreNames: [] }),
      googleSearchTool(),
      googleMapsTool(),
      urlContextTool(),
      computerUseTool({
        environment: Environment.ENVIRONMENT_BROWSER,
        excludedPredefinedFunctions: [],
      }),
      // @ts-expect-error - gemini-3.5-flash does not support google_search_retrieval
      googleSearchRetrievalTool(),
    ])
  })

  it('gemini-3.5-flash-lite accepts code_execution, file_search, google_search, google_maps, url_context but rejects computer_use', () => {
    const adapter = geminiText('gemini-3.5-flash-lite')
    typedTools(adapter, [
      userTool,
      codeExecutionTool(),
      fileSearchTool({ fileSearchStoreNames: [] }),
      googleSearchTool(),
      googleMapsTool(),
      urlContextTool(),
      // @ts-expect-error - gemini-3.5-flash-lite does not support computer_use
      computerUseTool({
        environment: Environment.ENVIRONMENT_BROWSER,
        excludedPredefinedFunctions: [],
      }),
      // @ts-expect-error - gemini-3.5-flash-lite does not support google_search_retrieval
      googleSearchRetrievalTool(),
    ])
  })
})
