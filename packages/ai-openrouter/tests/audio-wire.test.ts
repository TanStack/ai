import { describe, expect, it } from 'vitest'
import { HTTPClient } from '@openrouter/sdk'
import { chat } from '@tanstack/ai'
import { createOpenRouterText } from '../src/adapters/text'
import { createOpenRouterResponsesText } from '../src/adapters/responses-text'

const adapters = [
  { name: 'chat', create: createOpenRouterText },
  { name: 'responses', create: createOpenRouterResponsesText },
] as const

async function capture(
  create: (typeof adapters)[number]['create'],
  source: any,
) {
  let body: any
  const httpClient = new HTTPClient({
    fetcher: async (request) => {
      if (!(request instanceof Request)) throw new Error('Missing request')
      body = JSON.parse(await request.text())
      return new Response('', {
        headers: { 'content-type': 'text/event-stream' },
      })
    },
  })
  const chunks = []
  for await (const chunk of chat({
    threadId: 'audio-wire',
    adapter: create('~google/gemini-flash-latest', 'test-key', { httpClient }),
    messages: [{ id: '1', role: 'user', parts: [{ type: 'audio', source }] }],
  }))
    chunks.push(chunk)
  return { body, chunks }
}

describe.each(adapters)('$name audio serialization', ({ name, create }) => {
  it.each([
    ['audio/wav', 'wav'],
    ['Audio/Wav; codecs=1', 'wav'],
    ['audio/mpeg', 'mp3'],
    ['audio/mpeg; codecs=mp3', 'mp3'],
    [undefined, 'mp3'],
  ])('sends %s as %s without changing bytes', async (mimeType, format) => {
    const { body } = await capture(create, {
      type: 'data',
      value: 'AQIDBA==',
      mimeType,
    })
    const part = (body.messages ?? body.input)[0].content[0]
    expect(part.input_audio).toEqual({ data: 'AQIDBA==', format })
  })

  it('keeps the existing URL reference', async () => {
    const { body } = await capture(create, {
      type: 'url',
      value: 'https://example.com/a.wav',
    })
    const part = (body.messages ?? body.input)[0].content[0]
    expect(part).toEqual(
      name === 'chat'
        ? { type: 'text', text: '[Audio: https://example.com/a.wav]' }
        : { type: 'input_file', file_url: 'https://example.com/a.wav' },
    )
  })

  it.each(
    name === 'chat'
      ? ['audio/webm;codecs=opus']
      : ['audio/ogg', 'audio/webm;codecs=opus'],
  )('does not mislabel unsupported %s', async (mimeType) => {
    const { body, chunks } = await capture(create, {
      type: 'data',
      value: 'AQIDBA==',
      mimeType,
    })
    expect(body).toBeUndefined()
    expect(chunks.some((chunk) => chunk.type === 'RUN_ERROR')).toBe(true)
  })
})

it('sends Ogg to Chat Completions', async () => {
  const { body } = await capture(createOpenRouterText, {
    type: 'data',
    value: 'AQIDBA==',
    mimeType: 'audio/ogg;codecs=opus',
  })
  expect(body.messages[0].content[0].input_audio).toEqual({
    data: 'AQIDBA==',
    format: 'ogg',
  })
})
