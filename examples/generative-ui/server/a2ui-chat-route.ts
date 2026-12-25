/**
 * A2UI chat endpoint using TanStack AI's core `genUI()` middleware.
 * Uses `@tanstack/ai-a2ui` (first-class A2UI 1.0) by default, or
 * `@tanstack/ai-standard-ui` with `@standard_ui/a2ui` when `mode === 'standard-ui'`.
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  chat,
  chatParamsFromRequestBody,
  genUI,
  maxIterations,
  toServerSentEventsResponse,
} from '@tanstack/ai'
import { a2ui } from '@tanstack/ai-a2ui'
import { standardUI } from '@tanstack/ai-standard-ui'
import { a2ui as standardA2ui } from '@standard_ui/a2ui'
import { openaiText } from '@tanstack/ai-openai'
import { anthropicText } from '@tanstack/ai-anthropic'

const MODELS: Record<string, string> = {
  openai: 'gpt-4o',
  anthropic: 'claude-sonnet-4-5-20250929',
}

function adapterFor(provider: string) {
  if (provider === 'anthropic') return anthropicText(MODELS.anthropic as any)
  return openaiText(MODELS.openai as any)
}

const SYSTEM_PROMPT = `Reply with ONE short sentence of prose, and call render_ui to show UI. Never put JSON in your prose.
To update an existing surface, reuse its surfaceId.`

function readJsonBody(req: IncomingMessage): Promise<any> {
  return new Promise((resolvePromise) => {
    let s = ''
    req.on('data', (c: Buffer) => (s += c))
    req.on('end', () => {
      try {
        resolvePromise(JSON.parse(s || '{}'))
      } catch {
        resolvePromise({})
      }
    })
  })
}

/** Handle POST /api/a2ui-chat: run chat() with genUI(), stream SSE. */
export async function handleA2uiChat(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const body = await readJsonBody(req)
  const params = await chatParamsFromRequestBody(body)
  const provider =
    typeof params.forwardedProps?.provider === 'string'
      ? params.forwardedProps.provider
      : 'openai'
  const useStandardUi = params.forwardedProps?.mode === 'standard-ui'

  const abortController = new AbortController()
  req.on('close', () => abortController.abort())

  const uiAdapter = useStandardUi
    ? standardUI({ adapter: standardA2ui })
    : a2ui()

  const stream = chat({
    adapter: adapterFor(provider),
    systemPrompts: [SYSTEM_PROMPT],
    agentLoopStrategy: maxIterations(6),
    middleware: [genUI({ adapter: uiAdapter })],
    messages: params.messages as any,
    threadId: params.threadId,
    runId: params.runId,
    abortController,
  })

  const response = toServerSentEventsResponse(stream, { abortController })
  res.statusCode = response.status
  response.headers.forEach((value, key) => res.setHeader(key, value))
  if (!response.body) {
    res.end()
    return
  }
  const reader = response.body.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value) res.write(Buffer.from(value))
    }
  } finally {
    res.end()
  }
}
