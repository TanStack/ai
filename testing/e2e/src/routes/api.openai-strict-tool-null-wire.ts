import { createFileRoute } from '@tanstack/react-router'
import {
  chat,
  createChatOptions,
  maxIterations,
  toolDefinition,
} from '@tanstack/ai'
import { createOpenaiChat } from '@tanstack/ai-openai'
import { openaiCompatibleText } from '@tanstack/ai-openai/compatible'
import { z } from 'zod'

const DUMMY_KEY = 'sk-e2e-test-dummy-key'

function makeEventStream(events: Array<unknown>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`))
      }
      controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      controller.close()
    },
  })
}

function makeToolCallStream(strictTools: boolean): ReadableStream<Uint8Array> {
  const responseId = 'resp_strict_tool_null'
  const itemId = 'call_strict_tool_null'
  const args = JSON.stringify(
    strictTools
      ? {
          mode: null,
          question: 'Which option?',
          options: null,
          nullableNote: null,
          labels: [{ key: 'env', value: 'prod' }],
          filter: { type: 'TEXT', operator: null, value: 'tokyo' },
        }
      : {
          question: 'Which option?',
          nullableNote: null,
          labels: { env: 'prod' },
          filter: { type: 'TEXT', value: 'tokyo' },
        },
  )
  return makeEventStream([
    {
      type: 'response.created',
      response: {
        id: responseId,
        object: 'response',
        model: 'gpt-5.2',
        status: 'in_progress',
        output: [],
      },
    },
    {
      type: 'response.output_item.added',
      response_id: responseId,
      output_index: 0,
      item: {
        id: itemId,
        call_id: itemId,
        type: 'function_call',
        name: 'ask_user',
        arguments: '',
        status: 'in_progress',
      },
    },
    {
      type: 'response.function_call_arguments.delta',
      response_id: responseId,
      item_id: itemId,
      output_index: 0,
      delta: args,
    },
    {
      type: 'response.function_call_arguments.done',
      response_id: responseId,
      item_id: itemId,
      output_index: 0,
      arguments: args,
    },
    {
      type: 'response.output_item.done',
      response_id: responseId,
      output_index: 0,
      item: {
        id: itemId,
        call_id: itemId,
        type: 'function_call',
        name: 'ask_user',
        arguments: args,
        status: 'completed',
      },
    },
    {
      type: 'response.completed',
      response: {
        id: responseId,
        object: 'response',
        model: 'gpt-5.2',
        status: 'completed',
        output: [
          {
            id: itemId,
            call_id: itemId,
            type: 'function_call',
            name: 'ask_user',
            arguments: args,
            status: 'completed',
          },
        ],
        usage: { input_tokens: 5, output_tokens: 3, total_tokens: 8 },
      },
    },
  ])
}

function makeTextStream(): ReadableStream<Uint8Array> {
  const responseId = 'resp_strict_tool_text'
  const itemId = 'msg_strict_tool_text'
  return makeEventStream([
    {
      type: 'response.created',
      response: {
        id: responseId,
        object: 'response',
        model: 'gpt-5.2',
        status: 'in_progress',
        output: [],
      },
    },
    {
      type: 'response.output_text.delta',
      response_id: responseId,
      item_id: itemId,
      output_index: 0,
      content_index: 0,
      delta: 'Tool executed.',
    },
    {
      type: 'response.completed',
      response: {
        id: responseId,
        object: 'response',
        model: 'gpt-5.2',
        status: 'completed',
        output: [
          {
            id: itemId,
            type: 'message',
            role: 'assistant',
            status: 'completed',
            content: [{ type: 'output_text', text: 'Tool executed.' }],
          },
        ],
        usage: { input_tokens: 8, output_tokens: 2, total_tokens: 10 },
      },
    },
  ])
}

export const Route = createFileRoute('/api/openai-strict-tool-null-wire')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const body: unknown = await request.json().catch(() => ({}))
        const approvalResume =
          typeof body === 'object' &&
          body !== null &&
          'resume' in body &&
          body.resume === true
        const strictTools = !(
          typeof body === 'object' &&
          body !== null &&
          'strictTools' in body &&
          body.strictTools === false
        )
        let requestCount = 0
        let firstRequestBody: unknown
        let executedInput: unknown

        const mockFetch: typeof fetch = async (input, init) => {
          requestCount++
          const request =
            input instanceof Request ? input : new Request(input, init)
          if (requestCount === 1) {
            firstRequestBody = JSON.parse(await request.text())
          }

          return new Response(
            !approvalResume && requestCount === 1
              ? makeToolCallStream(strictTools)
              : makeTextStream(),
            { headers: { 'Content-Type': 'text/event-stream' } },
          )
        }

        const askUser = toolDefinition({
          name: 'ask_user',
          description: 'Ask the user to choose an option',
          inputSchema: z.object({
            mode: z.enum(['canary']).optional(),
            question: z.string(),
            options: z.array(z.string()).optional(),
            nullableNote: z.string().nullable(),
            labels: z.record(z.string(), z.string()),
            filter: z.discriminatedUnion('type', [
              z.object({
                type: z.literal('TEXT'),
                operator: z.enum(['CONTAINS', 'EQUAL']).optional(),
                value: z.string(),
              }),
              z.object({
                type: z.literal('DATE'),
                value: z.string().nullable(),
              }),
            ]),
          }),
        }).server((input) => {
          executedInput = input
          return { accepted: true }
        })
        const adapter = strictTools
          ? createOpenaiChat('gpt-5.2', DUMMY_KEY, { fetch: mockFetch })
          : openaiCompatibleText('local', {
              api: 'responses',
              baseURL: 'https://compatible.test/v1',
              apiKey: DUMMY_KEY,
              fetch: mockFetch,
              strictTools: false,
            })
        const text: Array<string> = []

        if (approvalResume) {
          const toolCallId = 'call_book'
          const args = JSON.stringify({
            destination: 'Tokyo',
            date: null,
            note: null,
          })
          const bookFlight = toolDefinition({
            name: 'bookFlight',
            description: 'Book a flight',
            needsApproval: true,
            inputSchema: {
              type: 'object',
              properties: {
                destination: { type: 'string' },
                date: { type: 'string' },
                note: { type: ['string', 'null'] },
              },
              required: ['destination'],
              additionalProperties: false,
            },
          }).server((input) => {
            executedInput = input
            return { booked: true }
          })
          let toolError: string | undefined
          try {
            for await (const chunk of chat({
              threadId: 'openai-strict-tool-null-wire',
              ...createChatOptions({ adapter }),
              messages: [
                {
                  role: 'user',
                  content: 'Book a flight to Tokyo. I have no date yet.',
                },
                {
                  role: 'assistant',
                  content: null,
                  toolCalls: [
                    {
                      id: toolCallId,
                      type: 'function',
                      function: { name: 'bookFlight', arguments: args },
                    },
                  ],
                },
              ],
              tools: [bookFlight],
              parentRunId: 'r1',
              resume: [
                {
                  interruptId: `approval_${toolCallId}`,
                  status: 'resolved',
                  payload: { approved: true },
                },
              ],
              repairToolInput: false,
              agentLoopStrategy: maxIterations(3),
            })) {
              if (
                chunk.type === 'TOOL_CALL_RESULT' &&
                typeof chunk.content === 'string' &&
                chunk.content.includes('Input validation failed')
              ) {
                toolError = chunk.content
              }
            }
          } catch (error) {
            return Response.json({
              ok: false,
              error: error instanceof Error ? error.message : String(error),
            })
          }
          return Response.json({
            ok: toolError === undefined && executedInput !== undefined,
            executedInput,
            toolError,
            requestCount,
          })
        }

        try {
          for await (const chunk of chat({
            threadId: 'openai-strict-tool-null-wire',
            ...createChatOptions({ adapter }),
            messages: [{ role: 'user', content: 'Ask me a question' }],
            tools: [askUser],
            agentLoopStrategy: maxIterations(3),
          })) {
            if (chunk.type === 'TEXT_MESSAGE_CONTENT') text.push(chunk.delta)
          }
        } catch (error) {
          return Response.json({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          })
        }

        return Response.json({
          ok: true,
          requestCount,
          firstRequestBody,
          executedInput,
          text: text.join(''),
        })
      },
    },
  },
})
