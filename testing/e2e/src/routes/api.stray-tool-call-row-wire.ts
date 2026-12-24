import { createFileRoute } from '@tanstack/react-router'
import { chat, createChatOptions, toolDefinition } from '@tanstack/ai'
import { createOpenaiChatCompletions } from '@tanstack/ai-openai'
import { z } from 'zod'
import type { ModelMessage } from '@tanstack/ai'

const DUMMY_KEY = 'sk-e2e-test-dummy-key'

function toolCall(id: string, name: string) {
  return { id, type: 'function' as const, function: { name, arguments: '{}' } }
}

/** A stray assistant row carries the id of the approved `gate` call. */
const strayRow: Array<ModelMessage> = [
  { id: 'u1', role: 'user', content: 'Go' },
  {
    id: 'a1',
    role: 'assistant',
    content: null,
    toolCalls: [toolCall('gate-0', 'gate'), toolCall('client-0', 'ask')],
  },
  { role: 'assistant', toolCallId: 'gate-0', content: 'A stray row.' },
  {
    id: 'stored-gate-0',
    role: 'tool',
    toolCallId: 'gate-0',
    content: JSON.stringify({
      approved: true,
      pendingExecution: true,
      message: 'User approved this action',
    }),
    metadata: { tanstack: { toolResultKind: 'approval' } },
  },
]

/** A split assistant turn whose first row also carries a `toolCallId`. */
const splitTurn: Array<ModelMessage> = [
  { id: 'u1', role: 'user', content: 'Go' },
  {
    id: 'a1',
    role: 'assistant',
    content: null,
    toolCallId: 'stray-0',
    toolCalls: [toolCall('client-0', 'ask')],
  },
  { id: 'a1-segment-1', role: 'assistant', content: 'Waiting for you.' },
]

/**
 * Runs `chat()` on a stored transcript with an unanswered client call. The
 * capturing `fetch` counts the model calls (no aimock fixture): the run must
 * stop on the client-tool interrupt before it reaches the model.
 */
async function run(threadId: string, messages: Array<ModelMessage>) {
  let modelCalls = 0
  const adapter = createOpenaiChatCompletions('gpt-5.5', DUMMY_KEY, {
    fetch: async () => {
      modelCalls++
      return new Response('data: [DONE]\n\n', {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      })
    },
  })
  const gate = toolDefinition({
    name: 'gate',
    description: 'Approved server tool',
    inputSchema: z.object({}),
    needsApproval: true,
  }).server(() => 'ran')
  const interruptedCallIds: Array<string | undefined> = []
  for await (const chunk of chat({
    ...createChatOptions({ adapter }),
    messages,
    tools: [gate, { name: 'ask', description: 'Ask the user.' }],
    threadId,
    runId: `${threadId}-run`,
    stream: true,
  })) {
    if (chunk.type === 'RUN_FINISHED' && chunk.outcome?.type === 'interrupt') {
      for (const interrupt of chunk.outcome.interrupts) {
        if (interrupt.reason === 'tanstack:client_tool_execution')
          interruptedCallIds.push(interrupt.toolCallId)
      }
    }
  }
  return { modelCalls, interruptedCallIds }
}

export const Route = createFileRoute('/api/stray-tool-call-row-wire')({
  server: {
    handlers: {
      POST: async () => {
        try {
          return Response.json({
            ok: true,
            strayRow: await run('stray-row', strayRow),
            splitTurn: await run('split-turn', splitTurn),
          })
        } catch (error) {
          return Response.json({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          })
        }
      },
    },
  },
})
