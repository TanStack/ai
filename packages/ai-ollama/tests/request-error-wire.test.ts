import { describe, expect, it } from 'vitest'
import { chat } from '@tanstack/ai'
import { createOllamaChat } from '../src/adapters/text'
import type { FetchWrapper } from '@tanstack/ai'

const messages = [{ role: 'user' as const, content: 'Hi' }]
const outputSchema = { type: 'object' as const, properties: {} }

// Answers the SDK's request with the 404 of a model that is not pulled.
const wrapFetch: FetchWrapper = () => async () =>
  Response.json({ error: "model 'nope' not found" }, { status: 404 })

describe('Ollama failed request', () => {
  it('keeps the HTTP status on RUN_ERROR', async () => {
    const errors = []
    for await (const chunk of chat({
      threadId: 'thread-1',
      adapter: createOllamaChat('nope', 'http://ollama.test'),
      messages,
      wrapFetch,
      debug: false,
    })) {
      if (chunk.type === 'RUN_ERROR') errors.push(chunk)
    }
    expect(errors).toHaveLength(1)
    expect(errors[0]?.message).toBe("model 'nope' not found")
    expect(errors[0]?.code).toBe('404')
    expect(errors[0]?.metadata?.tanstack?.status).toBe(404)
  })

  it('keeps the HTTP status on a failed structured output call', async () => {
    await expect(
      chat({
        threadId: 'thread-1',
        adapter: createOllamaChat('nope', 'http://ollama.test'),
        messages,
        outputSchema,
        wrapFetch,
        debug: false,
      }),
    ).rejects.toMatchObject({
      message: expect.stringContaining("model 'nope' not found"),
      code: '404',
      status: 404,
    })
  })
})
