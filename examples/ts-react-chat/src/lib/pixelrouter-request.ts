import type { MediaPrompt } from '@tanstack/ai/client'

// Keep one token across transport retries and repeated clicks after a lost
// response. A changed prompt or a completed result starts a new intent.
export function createPixelRouterRequest() {
  let pending: { prompt: string; id: string } | undefined
  return {
    forPrompt(prompt: MediaPrompt) {
      if (
        typeof prompt !== 'string' &&
        prompt.some((part) => part.type !== 'text')
      )
        throw new Error('Pixel Router accepts text only')
      const text = JSON.stringify(prompt)
      if (pending?.prompt !== text) {
        pending = { prompt: text, id: crypto.randomUUID() }
      }
      return pending.id
    },
    complete() {
      pending = undefined
    },
  }
}
