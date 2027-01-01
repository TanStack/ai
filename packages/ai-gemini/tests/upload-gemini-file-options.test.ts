import { beforeEach, describe, expect, it, vi } from 'vitest'
import { uploadGeminiFile } from '../src/files'
import type * as Utils from '../src/utils'

const mocks = vi.hoisted(() => ({ upload: vi.fn(), get: vi.fn() }))

vi.mock('../src/utils', async (importOriginal) => ({
  ...(await importOriginal<typeof Utils>()),
  createGeminiClient: () => ({
    files: { upload: mocks.upload, get: mocks.get },
  }),
}))

describe('uploadGeminiFile poll/timeout options', () => {
  beforeEach(() => {
    mocks.upload.mockReset()
    mocks.get.mockReset()
    mocks.upload.mockResolvedValue({
      name: 'files/a',
      state: 'ACTIVE',
      uri: 'https://x/files/a',
    })
  })

  it.each([Number.NaN, 0, -1, Number.POSITIVE_INFINITY, 2_147_483_648])(
    'rejects pollIntervalMs=%s before uploading',
    async (pollIntervalMs) => {
      await expect(
        uploadGeminiFile(new Blob(['x']), { apiKey: 'k', pollIntervalMs }),
      ).rejects.toThrow(/pollIntervalMs/)
      expect(mocks.upload).not.toHaveBeenCalled()
    },
  )

  it.each([Number.NaN, -1])(
    'rejects timeoutMs=%s before uploading',
    async (timeoutMs) => {
      await expect(
        uploadGeminiFile(new Blob(['x']), { apiKey: 'k', timeoutMs }),
      ).rejects.toThrow(/timeoutMs/)
      expect(mocks.upload).not.toHaveBeenCalled()
    },
  )

  it('accepts an infinite timeout and a small poll interval', async () => {
    const result = await uploadGeminiFile(new Blob(['x']), {
      apiKey: 'k',
      pollIntervalMs: 1,
      timeoutMs: Number.POSITIVE_INFINITY,
    })
    expect(result.uri).toBe('https://x/files/a')
    expect(mocks.upload).toHaveBeenCalledTimes(1)
  })
})
