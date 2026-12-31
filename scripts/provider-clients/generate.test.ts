import { afterEach, expect, it, vi } from 'vitest'

vi.mock('node:child_process', () => ({
  execFileSync: () => {
    throw new Error('Generation started with incomplete inputs')
  },
}))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

it.each([
  ['list', '503 listing activities for fal'],
  ['missing', 'Incomplete fal activity list'],
  ['skipped', 'Incomplete fal activity video'],
])(
  'stops before writing partial fal clients on a %s failure',
  async (failure, message) => {
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/providers'))
        return Response.json({ providers: [{ id: 'fal' }] })
      if (url.endsWith('/schemas/fal')) {
        if (failure === 'list') return new Response(null, { status: 503 })
        return Response.json({
          activities:
            failure === 'missing' ? { image: [] } : { image: [], video: [] },
        })
      }
      if (url.endsWith('activity=video')) {
        return Response.json(
          { error: { code: 'no_endpoints' } },
          { status: 404 },
        )
      }
      return Response.json({
        openapi: '3.1.0',
        paths: {},
        components: { schemas: {} },
      })
    })
    await expect(import('./generate')).rejects.toThrow(message)
  },
)
