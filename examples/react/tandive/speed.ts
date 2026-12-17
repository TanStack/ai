import { openaiText } from '@tanstack/ai-openai'
import { openaiResponsesSocket } from '@tanstack/ai-openai/responses-socket'
import type { AnyTextAdapter } from '@tanstack/ai'

// Bind each value to its label. The planner cannot swap two fields.
export function fieldPlan(task: string, signal: AbortSignal) {
  const list = /^fill(?: [^:=.]+)?:\s*(.+)$/is.exec(task)?.[1]
  if (!list) return
  const steps = []
  for (const pair of list.split(/[,\n]/)) {
    const parts = pair.split('=').map((part) => part.trim())
    const [name, text] = parts
    if (
      parts.length !== 2 ||
      !name ||
      !text ||
      name.length > 512 ||
      text.length > 16384
    )
      return
    steps.push({ type: 'fill' as const, name, text })
  }
  if (
    steps.length > 8 ||
    new Set(steps.map((step) => step.name)).size !== steps.length
  )
    return
  const config = { maxRetries: 0, defaultModelOptions: { store: false } }
  return {
    signal,
    steps,
    planner: {
      task:
        task +
        '\nUse only fill, in the exact order given. Do not focus or submit.',
      adapter: openaiText('gpt-6-luna', config),
      predictive: true,
      reasoning: 'off' as const,
      fallbackAdapter: openaiText('gpt-6.3-astra', config),
      fallbackReasoning: 'low' as const,
    },
  }
}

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
  const config = {
    fetch: socket?.fetch,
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

export function predictive(socket: Awaited<ReturnType<typeof connect>>) {
  const config = {
    fetch: socket?.fetch,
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
