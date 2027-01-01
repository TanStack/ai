import { uploadGeminiFile } from '@tanstack/ai-gemini'
import { test, expect } from './fixtures'

test('Gemini checks polling options before opening the file', async () => {
  const apiKey = 'test'
  await expect(
    uploadGeminiFile('missing.mp4', { apiKey, pollIntervalMs: 0 }),
  ).rejects.toThrow('pollIntervalMs')
  await expect(
    uploadGeminiFile('missing.mp4', { apiKey, timeoutMs: Number.NaN }),
  ).rejects.toThrow('timeoutMs')
})
