import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { chat } from '@tanstack/ai'
import { createOllamaChat } from '../src/adapters/text'

const messages = [{ role: 'user' as const, content: 'Hi' }]
const outputSchema = { type: 'object' as const, properties: {} }

describe('Ollama failed request', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', async () =>
      Response.json({ error: "model 'nope' not found" }, { status: 404 }),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('keeps the HTTP status on RUN_ERROR', async () => {
    const errors = []
    for await (const chunk of chat({
      threadId: 'thread-1',
      adapter: createOllamaChat('nope', 'http://ollama.test'),
      messages,
      debug: false,
    })) {
      if (chunk.type === 'RUN_ERROR') errors.push(chunk)
    }
    expect(errors).toHaveLength(1)
    expect(errors[0]?.message).toBe("model 'nope' not found")
    expect(errors[0]?.metadata?.tanstack?.status).toBe(404)
  })

  it('keeps the HTTP status on a failed structured output call', async () => {
    await expect(
      chat({
        threadId: 'thread-1',
        adapter: createOllamaChat('nope', 'http://ollama.test'),
        messages,
        outputSchema,
        debug: false,
      }),
    ).rejects.toMatchObject({
      message: expect.stringContaining("model 'nope' not found"),
      status: 404,
    })
  })
})
