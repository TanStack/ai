import { test, expect } from './fixtures'

// The mock protocol is described at `bedrockConverseCacheMount` in global-setup.ts.
test.describe('bedrock-converse — prompt cache checkpoints', () => {
  test('preserves request metadata and service tier alongside cache points', async ({
    request,
  }) => {
    const res = await request.post(
      '/api/bedrock-converse-cache?request-options',
    )
    expect(res.ok()).toBe(true)
    expect(await res.json()).toMatchObject({
      ok: true,
      observed: {
        requestMetadata: { application: 'my-app', environment: 'production' },
        serviceTier: { type: 'default' },
        tools: true,
        system: true,
        lastMessage: true,
      },
    })
  })

  test('cachePoint blocks reach the request and cache counts reach usage', async ({
    request,
  }) => {
    const res = await request.post('/api/bedrock-converse-cache')
    expect(res.ok()).toBe(true)

    const { ok, error, observed, usage } = (await res.json()) as {
      ok: boolean
      error?: string
      observed?: {
        tools: boolean
        system: boolean
        lastMessage: boolean
        texts: Array<string>
      }
      usage?: {
        promptTokens?: number
        promptTokensDetails?: {
          cachedTokens?: number
          cacheWriteTokens?: number
        }
      }
    }

    expect(error ?? null).toBeNull()
    expect(ok).toBe(true)
    expect(observed).toEqual({
      tools: true,
      system: true,
      lastMessage: true,
      texts: ['go'],
    })
    // promptTokens is the total input: 3 uncached + 8409 cache read + 0 write.
    expect(usage).toMatchObject({
      promptTokens: 8412,
      promptTokensDetails: { cachedTokens: 8409, cacheWriteTokens: 0 },
    })
  })

  test('an empty text part in the history sends no text block', async ({
    request,
  }) => {
    const res = await request.post('/api/bedrock-converse-cache?empty-text')
    expect(res.ok()).toBe(true)
    expect(await res.json()).toMatchObject({
      ok: true,
      observed: { texts: ['go'] },
    })
  })
})
