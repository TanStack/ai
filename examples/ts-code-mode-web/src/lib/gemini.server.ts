import { geminiText } from '@tanstack/ai-gemini'
import { GEMINI_OPTIONS } from './gemini-models'

export function demoGeminiText(model?: string) {
  const selected = model
    ? GEMINI_OPTIONS.find((option) => option.model === model)
    : GEMINI_OPTIONS[0]
  if (!selected) {
    throw new Error(`Unknown Gemini model: ${model}`)
  }
  // Helium is available in the API ahead of the adapter's generated model union.
  return geminiText(selected.model as Parameters<typeof geminiText>[0])
}
