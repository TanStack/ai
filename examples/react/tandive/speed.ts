import { openaiText } from '@tanstack/ai-openai'
import { openaiResponsesSocket } from '@tanstack/ai-openai/responses-socket'
import type { AnyTextAdapter } from '@tanstack/ai'

export async function connect(signal: AbortSignal) {
  if (process.env.OPENAI_BASE_URL) return
  const opening = new AbortController()
  const cancel = () => opening.abort()
  const timer = setTimeout(cancel, 1500)
  signal.addEventListener('abort', cancel, { once: true })
  try {
    signal.throwIfAborted()
    return await openaiResponsesSocket({ signal: opening.signal })
  } catch {
    // Networks that block WebSockets can still use the HTTP adapter.
    return undefined
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', cancel)
  }
}

// A failed tool or unchanged screen gets a reasoning turn. Routine steps
// stay on the fast adapter without a separate routing request.
export function screenAdapter(
  socket: Awaited<ReturnType<typeof connect>>,
): AnyTextAdapter {
  // A control plan and the screen model have independent Responses histories.
  let first = true
  const send: typeof fetch = (input, init) => {
    if (first) {
      first = false
      if (socket && !socket.nextTask()) socket = undefined
    }
    return (socket?.fetch ?? fetch)(input, init)
  }
  const config = {
    fetch: send,
    maxRetries: 0,
    defaultModelOptions: { store: false },
  }
  const fast = openaiText('gpt-6-luna', config)
  const review = openaiText('gpt-6.3-astra', config)
  let lastImage: string | undefined
  return {
    ...fast,
    structuredOutput: fast.structuredOutput.bind(fast),
    async *chatStream(options) {
      const last = options.messages.at(-1)
      const content = last?.content
      const part = Array.isArray(content)
        ? content.find((p) => p.type === 'image')
        : undefined
      const image = part?.source.type === 'data' ? part.source.value : undefined
      const retry =
        last?.error !== undefined ||
        (image !== undefined && image === lastImage) ||
        (typeof content === 'string' &&
          content.startsWith('Controls unavailable.'))
      if (image) lastImage = image
      const model = retry ? review : fast
      yield* model.chatStream({
        ...options,
        model: model.model,
        reasoning: { level: retry ? 'low' : 'off', summary: false },
      })
    },
  }
}

export function predictive(current: () => Awaited<ReturnType<typeof connect>>) {
  const send: typeof fetch = (input, init) =>
    (current()?.fetch ?? fetch)(input, init)
  const config = {
    fetch: send,
    maxRetries: 0,
    defaultModelOptions: { store: false },
  }
  return {
    strategy: 'predictive' as const,
    planner: openaiText('gpt-6-luna', config),
    fallback: openaiText('gpt-6.3-astra', {
      maxRetries: 0,
      defaultModelOptions: { store: false },
    }),
    self: process.env.TANDIVE_SELF,
  }
}
