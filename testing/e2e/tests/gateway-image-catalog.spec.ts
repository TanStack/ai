import { expect, test } from '@playwright/test'
import { LLMGATEWAY_CHAT_MODELS } from '@tanstack/ai-llmgateway'
import { NEON_CHAT_MODELS, NEON_IMAGE_MODELS } from '@tanstack/ai-neon'
import { models as llmGateway } from '../../../scripts/llmgateway.models.ts'
import { models as neon } from '../../../scripts/neon.models.ts'

test('LLM Gateway excludes image output from chat, including mixed output', () => {
  const chat = new Set<string>(LLMGATEWAY_CHAT_MODELS)
  const images: Array<string> = []
  for (const { id, architecture } of llmGateway) {
    if (typeof id !== 'string' || id.includes('/')) continue
    const outputs = architecture?.output_modalities
    if (Array.isArray(outputs) && outputs.includes('image')) images.push(id)
  }
  expect(images.length).toBeGreaterThan(0)
  expect(images.filter((id) => chat.has(id))).toEqual([])
})

test('Neon separates direct image output from chat models with an image tool', () => {
  const chat = new Set<string>(NEON_CHAT_MODELS)
  const images = new Set<string>(NEON_IMAGE_MODELS)
  for (const { id, released, capabilities, modalities } of neon) {
    if (!released) continue
    if (capabilities?.image_output && capabilities.chat !== 'not-served') {
      expect(images.has(id), id).toBe(true)
      expect(chat.has(id), id).toBe(false)
    } else if (
      capabilities?.responses &&
      modalities?.output?.includes('image')
    ) {
      expect(chat.has(id), id).toBe(true)
      expect(images.has(id), id).toBe(false)
    }
  }
})
