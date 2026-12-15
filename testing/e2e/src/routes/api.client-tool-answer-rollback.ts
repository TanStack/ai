import { createFileRoute } from '@tanstack/react-router'
import { chat, chatParamsFromRequestBody, toolDefinition } from '@tanstack/ai'
import { fakeText } from '@tanstack/ai/testing'
import { ChatClient, stream } from '@tanstack/ai-client'
import { z } from 'zod'

/**
 * Issue #2401: a `ChatClient` answers a client-tool interrupt, and the request
 * with the answer fails. The answer must not stay on the `tool-call` part, and
 * its `tool-result` part must go. A later `retryInterrupts()` that succeeds
 * must put the answer back.
 *
 * The client talks to `chat()` in the same process through `stream()`. The
 * second request (the first answer) throws, as a failed `fetch` does.
 *
 * Exempt from the aimock policy: `fakeText` answers, never an LLM provider.
 */

const TOOL_CALL_ID = 'call_ask'

const askTool = toolDefinition({
  name: 'ask',
  description: 'Ask the user',
  inputSchema: z.object({ question: z.string() }),
  outputSchema: z.object({ team: z.string() }),
}).client()

async function waitUntil(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error('Timed out.')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

export const Route = createFileRoute('/api/client-tool-answer-rollback')({
  server: {
    handlers: {
      POST: async () => {
        try {
          const fake = fakeText()
          fake.setResponses([
            {
              toolCalls: [
                {
                  id: TOOL_CALL_ID,
                  name: 'ask',
                  input: { question: 'Which team?' },
                },
              ],
            },
            { text: 'Thanks.' },
          ])
          let requests = 0
          const client = new ChatClient({
            threadId: 'client-tool-answer-rollback',
            tools: [askTool],
            connection: stream(
              async function* (_messages, _data, _signal, input) {
                requests += 1
                if (requests === 2) throw new TypeError('fetch failed')
                // `JSON.parse(JSON.stringify(...))` stands in for the HTTP hop.
                const params = await chatParamsFromRequestBody(
                  JSON.parse(JSON.stringify(input)),
                )
                yield* chat({
                  adapter: fake,
                  messages: params.messages,
                  tools: [askTool],
                  stream: true,
                  threadId: params.threadId,
                  runId: params.runId,
                  ...(params.parentRunId
                    ? { parentRunId: params.parentRunId }
                    : {}),
                  ...(params.resume ? { resume: params.resume } : {}),
                })
              },
            ),
          })
          const settled = () =>
            waitUntil(
              () =>
                !client.getInterruptState().resuming && !client.getIsLoading(),
            )
          const answer = () => {
            const parts = client.getMessages().flatMap((m) => m.parts)
            const call = parts.find(
              (part) => part.type === 'tool-call' && part.id === TOOL_CALL_ID,
            )
            return {
              state: call?.type === 'tool-call' ? call.state : undefined,
              output: call?.type === 'tool-call' ? call.output : undefined,
              hasToolResult: parts.some(
                (part) =>
                  part.type === 'tool-result' &&
                  part.toolCallId === TOOL_CALL_ID,
              ),
            }
          }

          await client.sendMessage('Pick a team.')
          await client
            .addToolResult({
              toolCallId: TOOL_CALL_ID,
              tool: 'ask',
              output: { team: 'Blue' },
            })
            .catch(() => {})
          await settled()
          const afterFailure = answer()

          client.retryInterrupts()
          await settled()
          const afterRetry = answer()

          return Response.json({
            ok: true,
            afterFailure,
            afterRetry,
            openInterrupts: client.getInterruptDescriptors().length,
            requests,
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
