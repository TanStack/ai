import { test, expect } from './fixtures'

/**
 * `grok-4.7`, `grok-4.6`, and `grok-4.5` take the xAI server tools.
 * `/api/grok-provider-tools-wire` passes `grokWebSearchTool()` and
 * `grokXSearchTool()` to each model and records the outgoing request.
 */
type WireResponse = {
  ok: boolean
  error?: string
  capturedRequests: Array<Record<string, unknown>>
}

for (const model of ['grok-4.7', 'grok-4.6', 'grok-4.5']) {
  test(`grok ${model} sends the web_search and x_search tools`, async ({
    request,
  }) => {
    const response = await request.post(
      `/api/grok-provider-tools-wire?model=${model}`,
    )
    expect(response.ok()).toBe(true)

    const result = (await response.json()) as WireResponse
    expect(result, result.error).toMatchObject({
      ok: true,
      capturedRequests: [
        { model, tools: [{ type: 'web_search' }, { type: 'x_search' }] },
      ],
    })
  })
}
