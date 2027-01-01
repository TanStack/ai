import { expect, test } from '@playwright/test'
import { deleteFile, getFile, uploadFile } from '@tanstack/ai'
import { falFiles } from '@tanstack/ai-fal'

test('pre-aborted file operations do not reach adapters', async () => {
  const requests: Array<string> = []
  const adapter = falFiles({
    apiKey: 'test-key',
    fetch: async (input, init) => {
      const request = new Request(input, init)
      requests.push(request.method)
      return request.method === 'POST'
        ? Response.json({
            upload_url: 'https://storage.example/upload',
            file_url: 'https://storage.example/file',
          })
        : new Response(null, { status: 200 })
    },
  })
  const reason = new Error('cancelled before dispatch')
  await expect(
    uploadFile({
      adapter,
      input: new Blob(['data']),
      abortSignal: AbortSignal.abort(reason),
    }),
  ).rejects.toBe(reason)
  expect(requests).toEqual([])
  await uploadFile({ adapter, input: new Blob(['data']) })
  expect(requests).toEqual(['POST', 'PUT'])

  const stored = new Map([['f1', { id: 'f1', provider: 'memory' as const }]])
  const calls: Array<string> = []
  const memory = {
    kind: 'files' as const,
    name: 'memory' as const,
    upload: async () => {
      calls.push('upload')
      const item = { id: 'f2', provider: 'memory' as const }
      stored.set(item.id, item)
      return item
    },
    get: async (id: string) => {
      calls.push('get')
      return stored.get(id)!
    },
    delete: async (id: string) => {
      calls.push('delete')
      stored.delete(id)
    },
  }
  const signal = AbortSignal.abort(reason)
  await expect(
    uploadFile({
      adapter: memory,
      input: new Blob(['data']),
      abortSignal: signal,
    }),
  ).rejects.toBe(reason)
  await expect(
    getFile({ adapter: memory, id: 'f1', abortSignal: signal }),
  ).rejects.toBe(reason)
  await expect(
    deleteFile({ adapter: memory, id: 'f1', abortSignal: signal }),
  ).rejects.toBe(reason)
  expect(calls).toEqual([])
  expect([...stored.keys()]).toEqual(['f1'])
})
