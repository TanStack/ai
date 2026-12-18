import { test, expect } from './fixtures'

interface WireCaseResult {
  ok: boolean
  error?: string
  contents?: Array<{
    role: string
    parts: Array<{
      text?: string
      functionResponse?: {
        id?: string
        name?: string
        response?: Record<string, unknown>
        parts?: Array<Record<string, unknown>>
      }
    }>
  }>
}

/**
 * Issue #2573: Vertex AI rejects a user content that merges functionResponse
 * parts with a following user message (`Requests ending with a model turn are
 * not supported`). Both native `vertexText` and legacy `createGeminiChat` with
 * `vertexai: true` must keep parallel/multimodal functionResponse parts grouped
 * in one user turn and place the subsequent user message in a separate user turn.
 */
test('vertex separates functionResponse turns from following user messages over the wire', async ({
  request,
}) => {
  const res = await request.post('/api/vertex-tool-response-turn-wire')
  expect(res.ok()).toBe(true)

  const result = (await res.json()) as {
    ok: boolean
    nativeVertex: WireCaseResult
    legacyVertex: WireCaseResult
  }

  for (const wireCase of [result.nativeVertex, result.legacyVertex]) {
    expect(wireCase.error).toBeUndefined()
    expect(wireCase.ok).toBe(true)
    expect(wireCase.contents?.map((c) => c.role)).toEqual([
      'user',
      'model',
      'user',
      'user',
    ])
    expect(wireCase.contents?.[2]?.parts).toEqual([
      {
        functionResponse: {
          id: 'call-1',
          name: 'webfetch',
          response: { content: 'page a' },
        },
      },
      {
        functionResponse: {
          id: 'call-2',
          name: 'webfetch',
          response: { content: 'page b' },
          parts: [{ inlineData: { data: 'BBBB', mimeType: 'image/png' } }],
        },
      },
    ])
    expect(wireCase.contents?.[3]?.parts).toEqual([{ text: 'Try again' }])
  }
})
