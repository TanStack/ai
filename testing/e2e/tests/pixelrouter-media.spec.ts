import { expect, test } from '@playwright/test'
import { generateImage, generateVideo } from '@tanstack/ai'
import {
  PixelRouterImage,
  PixelRouterVideo,
} from '../../../examples/ts-react-media/src/lib/pixelrouter'
import { createPixelRouterRequest } from '../../../examples/ts-react-media/src/lib/pixelrouter-request'

const requestId = crypto.randomUUID()
const key = 'pr_test_' + '0'.repeat(48)
const id = 'gen_00000000-0000-0000-0000-000000000001'

for (const type of ['image', 'video'] as const) {
  test('Pixel Router Auto submits once for ' + type, async () => {
    const original = globalThis.fetch
    const quote = { type, model: 'example/model', sandbox: true, cost_usd: 0.1 }
    const pending = { ...quote, id, status: 'pending' }
    const output = '/media/sample.' + (type === 'image' ? 'png' : 'mp4')
    const rows = [
      quote,
      quote,
      { sandbox: true, frozen: false, available_usd: 2 },
      pending,
      { ...pending, status: 'completed', output },
    ]
    const paths: Array<string> = []
    globalThis.fetch = async (url, options) => {
      paths.push(new URL(String(url)).pathname)
      if (paths.length === 4) {
        expect(new Headers(options?.headers).get('Idempotency-Key')).toBe(
          requestId,
        )
        expect(JSON.parse(String(options?.body))).toMatchObject({
          model: 'example/model',
          max_cost: 0.1,
        })
      }
      return Response.json(rows.shift())
    }
    try {
      const prompt = 'A lake at dawn'
      if (type === 'image') {
        const result = await generateImage({
          threadId: 'test-pixelrouter',
          adapter: new PixelRouterImage(key, requestId),
          prompt,
        })
        expect(result.images[0]?.url).toBe('https://pixelrouter.ai' + output)
      } else {
        const events: Array<unknown> = []
        for await (const chunk of generateVideo({
          threadId: 'test-pixelrouter',
          adapter: new PixelRouterVideo(key, requestId),
          prompt,
          stream: true,
          pollingInterval: 1,
        })) {
          events.push(chunk)
        }
        expect(JSON.stringify(events)).toContain(
          'https://pixelrouter.ai' + output,
        )
      }
      expect(paths).toEqual([
        '/v1/quotes',
        '/v1/quotes',
        '/v1/balance',
        '/v1/generations',
        '/v1/generations/' + id,
      ])
    } finally {
      globalThis.fetch = original
    }
  })
}

test('Retry after a lost response keeps the original token and the receipt on failure', async () => {
  const request = createPixelRouterRequest()
  const prompt = 'A lake at dawn'
  const original = globalThis.fetch
  const tokens: Array<string | null> = []
  const quote = {
    type: 'image',
    model: 'example/model',
    sandbox: true,
    cost_usd: 0.1,
  }
  globalThis.fetch = async (url, options) => {
    const path = new URL(String(url)).pathname
    if (path.endsWith('/quotes')) return Response.json(quote)
    if (path.endsWith('/balance'))
      return Response.json({ sandbox: true, frozen: false, available_usd: 1 })
    tokens.push(new Headers(options?.headers).get('Idempotency-Key'))
    if (tokens.length === 1) throw new Error('lost response')
    return Response.json({
      ...quote,
      cost_usd: 0.5,
      status: 'completed',
      id,
      output: '/media/fixture.png',
    })
  }
  try {
    const attempt = () =>
      generateImage({
        threadId: 'retry-image',
        adapter: new PixelRouterImage(key, request.forPrompt(prompt)),
        prompt,
      })
    await expect(attempt()).rejects.toThrow('Submission uncertain')
    await expect(attempt()).rejects.toThrow(id)
    expect(tokens).toEqual([
      request.forPrompt(prompt),
      request.forPrompt(prompt),
    ])
    request.complete()
    expect(request.forPrompt(prompt)).not.toBe(tokens[0])
    const another = request.forPrompt('A mountain')
    expect(another).not.toBe(request.forPrompt(prompt))
  } finally {
    globalThis.fetch = original
  }
})

test('An interrupted video poll keeps the accepted receipt', async () => {
  const original = globalThis.fetch
  const quote = {
    type: 'video',
    model: 'example/model',
    sandbox: true,
    cost_usd: 0.1,
  }
  const rows = [
    quote,
    quote,
    { sandbox: true, frozen: false, available_usd: 1 },
    { id, status: 'pending', sandbox: true },
  ]
  globalThis.fetch = async () => {
    const row = rows.shift()
    if (!row) throw new Error('lost response')
    return Response.json(row)
  }
  try {
    const adapter = new PixelRouterVideo(key, requestId)
    const { jobId } = await generateVideo({
      prompt: 'A lake at dawn',
      adapter,
      threadId: 'lost-video',
      stream: false,
    })
    await expect(adapter.getVideoStatus(jobId)).rejects.toThrow(id)
    expect(jobId).toBe(id)
  } finally {
    globalThis.fetch = original
  }
})
