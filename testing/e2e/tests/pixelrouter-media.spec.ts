import { expect, test } from '@playwright/test'
import { generateImage, generateVideo } from '@tanstack/ai'
import {
  PixelRouterImage,
  PixelRouterVideo,
} from '../../../examples/ts-react-media/src/lib/pixelrouter'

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
        expect(
          new Headers(options?.headers).get('Idempotency-Key'),
        ).toBeTruthy()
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
          adapter: new PixelRouterImage(key),
          prompt,
        })
        expect(result.images[0]?.url).toBe('https://pixelrouter.ai' + output)
      } else {
        const events: Array<unknown> = []
        for await (const chunk of generateVideo({
          threadId: 'test-pixelrouter',
          adapter: new PixelRouterVideo(key),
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
