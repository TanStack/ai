import { createFileRoute } from '@tanstack/react-router'
import {
  LogRecordsCapability,
  MetadataCapability,
  chat,
  createChatOptions,
  defineChatMiddleware,
  maxIterations,
  provideLogRecords,
  provideMetadata,
} from '@tanstack/ai'
import { createOpenaiChat } from '@tanstack/ai-openai'
import {
  evictOldest,
  projectCompaction,
  summarizeOldest,
  withCompaction,
} from '@tanstack/ai-compaction'
import type { CompactionInfo } from '@tanstack/ai-compaction'
import type { ChatMiddleware, MetadataStore, ModelMessage } from '@tanstack/ai'

const DUMMY_KEY = 'sk-e2e-test-dummy-key'
const THREAD = 'compaction-usage-wire'
/** Where `withCompaction` keeps a ready background summary. */
const BACKGROUND_NAMESPACE = '@tanstack/ai-compaction:background'

/** One OpenAI Responses answer `ok` that reports `inputTokens` of usage. */
function textStream(callNumber: number, inputTokens: number) {
  const encoder = new TextEncoder()
  const id = `resp_usage_${callNumber}`
  const itemId = `msg_usage_${callNumber}`
  const events = [
    {
      type: 'response.created',
      response: { id, object: 'response', status: 'in_progress', output: [] },
    },
    {
      type: 'response.output_text.delta',
      response_id: id,
      item_id: itemId,
      output_index: 0,
      content_index: 0,
      delta: 'ok',
    },
    {
      type: 'response.completed',
      response: {
        id,
        object: 'response',
        status: 'completed',
        output: [
          {
            id: itemId,
            type: 'message',
            role: 'assistant',
            status: 'completed',
            content: [{ type: 'output_text', text: 'ok' }],
          },
        ],
        usage: {
          input_tokens: inputTokens,
          output_tokens: 2,
          total_tokens: inputTokens + 2,
        },
      },
    },
  ]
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

// About 15 + 10 + 3 = 28 estimated tokens.
const shortChat: Array<ModelMessage> = [
  { role: 'user', content: `SECRET_ALPHA_ONE ${'x'.repeat(40)}` },
  { role: 'assistant', content: 'x'.repeat(40) },
  { role: 'user', content: 'KEEP_ME_LAST' },
]
// The first run's messages, its answer, and one new question.
const nextTurn: Array<ModelMessage> = [
  ...shortChat,
  { role: 'assistant', content: 'ok' },
  { role: 'user', content: 'next' },
]

// About 41 + 10 + 10 = 61 estimated tokens: over atTokens 50, under maxTokens 100.
const backgroundChat: Array<ModelMessage> = [
  { role: 'user', content: `OLD_DETAIL ${'x'.repeat(150)}` },
  { role: 'assistant', content: 'x'.repeat(40) },
  { role: 'user', content: 'x'.repeat(40) },
]

type Case =
  | 'usage'
  | 'compact-next'
  | 'durable'
  | 'background'
  | 'overflow'
  | 'provider-view'
  | 'native-concurrent'

function isCase(value: string | null): value is Case {
  return (
    value === 'usage' ||
    value === 'compact-next' ||
    value === 'durable' ||
    value === 'background' ||
    value === 'overflow' ||
    value === 'provider-view' ||
    value === 'native-concurrent'
  )
}

/** A metadata store in a Map, so the route can read what compaction wrote. */
function mapStore(): MetadataStore {
  const values = new Map<string, unknown>()
  return {
    get: async (namespace, key) => values.get(`${namespace}:${key}`) ?? null,
    set: async (namespace, key, value) => {
      values.set(`${namespace}:${key}`, value)
    },
    delete: async (namespace, key) => {
      values.delete(`${namespace}:${key}`)
    },
  }
}

/**
 * Wire checks for the newer `withCompaction` options. A capturing `fetch`
 * answers each OpenAI Responses call and records the request body.
 *
 * POST `?case=`:
 * - `usage`: `countTokens: 'usage'`. The first call reports 500 input tokens.
 *   The estimate of the second run is small, but the saved usage is over
 *   `maxTokens`, so the second request is compacted.
 * - `compact-next`: `auto: false` and a large `maxTokens`. `compactNext`
 *   compacts the first request anyway.
 * - `durable`: a host middleware provides `LogRecordsCapability`. The
 *   compaction goes into the log, and `projectCompaction` folds it to the
 *   list the model got.
 * - `background`: `background: { atTokens }`. The first run starts the
 *   summary and does not wait for it. The second run applies it.
 * - `overflow`: the first call fails with OpenAI's `context_length_exceeded`.
 *   `withCompaction` compacts and calls the model again in the same run.
 * - `provider-view`: an earlier middleware sets `providerMessages`, as
 *   routed history does. The first run summarizes. The second run reuses
 *   that checkpoint and does not summarize again.
 * - `native-concurrent`: two overlapping runs on the same threadId share one
 *   `withCompaction` instance with `native` enabled. Run B's `onConfig` runs
 *   before Run A finishes; Run A's after-turn native compaction must still
 *   send Run A's `instructions`.
 */
export const Route = createFileRoute('/api/compaction-usage-wire')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const which = new URL(request.url).searchParams.get('case')
        if (!isCase(which)) {
          return Response.json({ ok: false, error: 'unknown case' })
        }

        const bodies: Array<unknown> = []
        const makeGate = () => {
          let release!: () => void
          const promise = new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 5_000)
            release = () => {
              clearTimeout(timer)
              resolve()
            }
          })
          return { promise, release }
        }
        const runBConfigured = makeGate()
        const runAFinished = makeGate()
        const fetchMock: typeof fetch = async (input, init) => {
          const req =
            input instanceof Request ? input : new Request(input, init)
          const parsed = JSON.parse(await req.text()) as Record<string, unknown>
          bodies.push(parsed)
          if (req.url.endsWith('/compact')) {
            return Response.json({
              id: 'cmp_1',
              object: 'response.compaction',
              created_at: 0,
              output: [
                {
                  type: 'compaction',
                  id: 'cmp_item_1',
                  encrypted_content: 'sealed',
                },
              ],
            })
          }
          if (which === 'native-concurrent') {
            if (parsed.instructions === 'RUN_A_PROMPT') {
              await runBConfigured.promise
              return new Response(textStream(bodies.length, 500), {
                headers: { 'Content-Type': 'text/event-stream' },
              })
            }
            if (parsed.instructions === 'RUN_B_PROMPT') {
              runBConfigured.release()
              await runAFinished.promise
              return new Response(textStream(bodies.length, 20), {
                headers: { 'Content-Type': 'text/event-stream' },
              })
            }
          }
          if (which === 'overflow' && bodies.length === 1) {
            return Response.json(
              {
                error: {
                  message:
                    "This model's maximum context length is 128000 tokens.",
                  type: 'invalid_request_error',
                  code: 'context_length_exceeded',
                },
              },
              { status: 400 },
            )
          }
          return new Response(
            textStream(
              bodies.length,
              bodies.length === 1 && which !== 'provider-view' ? 500 : 20,
            ),
            { headers: { 'Content-Type': 'text/event-stream' } },
          )
        }
        const adapter = createOpenaiChat('gpt-5.2', DUMMY_KEY, {
          fetch: fetchMock,
        })

        const compacted: Array<CompactionInfo> = []
        const onCompact = (info: CompactionInfo) => {
          compacted.push(info)
        }
        const records: Array<{ type: string } & Record<string, unknown>> = []
        const errors: Array<string | undefined> = []
        const store = mapStore()
        const host = defineChatMiddleware({
          name: 'e2e-host',
          provides: [LogRecordsCapability, MetadataCapability],
          setup(ctx) {
            provideLogRecords(ctx, {
              append: async (batch) => {
                records.push(...batch)
              },
            })
            provideMetadata(ctx, store)
          },
        })

        const run = async (
          messages: Array<ModelMessage>,
          runId: string,
          middleware: Array<ChatMiddleware>,
          systemPrompts?: Array<string>,
        ) => {
          for await (const chunk of chat({
            ...createChatOptions({ adapter }),
            messages,
            ...(systemPrompts ? { systemPrompts } : {}),
            threadId: THREAD,
            runId,
            middleware,
            agentLoopStrategy: maxIterations(1),
          })) {
            if (chunk.type === 'RUN_ERROR') errors.push(chunk.code)
          }
        }

        try {
          if (which === 'usage') {
            const compaction = withCompaction({
              maxTokens: 100,
              countTokens: 'usage',
              strategy: evictOldest({ keepRecentTokens: 15 }),
              onCompact,
            })
            await run(shortChat, 'usage-1', [compaction])
            await run(nextTurn, 'usage-2', [compaction])
          }

          if (which === 'compact-next') {
            const compaction = withCompaction({
              maxTokens: 100_000,
              auto: false,
              strategy: evictOldest({ keepRecentTokens: 15 }),
              onCompact,
            })
            compaction.compactNext(THREAD)
            await run(shortChat, 'compact-next-1', [compaction])
          }

          if (which === 'overflow') {
            const compaction = withCompaction({
              maxTokens: 100_000,
              strategy: evictOldest({ keepRecentTokens: 15 }),
              onCompact,
            })
            await run(shortChat, 'overflow-1', [compaction])
          }

          if (which === 'durable') {
            const compaction = withCompaction({
              maxTokens: 20,
              durable: true,
              strategy: evictOldest({ keepRecentTokens: 15 }),
              onCompact,
            })
            await run(shortChat, 'durable-1', [host, compaction])
          }

          if (which === 'provider-view') {
            // Like routed history: a new array on each call, with a long
            // folded message in front of the canonical list.
            const routedHistory: ChatMiddleware = {
              name: 'e2e-routed-history',
              onConfig: (_ctx, config) => ({
                providerMessages: [
                  {
                    role: 'user',
                    content: `FOLDED_SPEAKER ${'x'.repeat(400)}`,
                  },
                  ...config.messages,
                ],
              }),
            }
            let summaries = 0
            const compaction = withCompaction({
              maxTokens: 100,
              countTokens: 'usage',
              strategy: summarizeOldest({
                summarize: async () => `EARLIER_SUMMARY_${++summaries}`,
                keepRecentTokens: 15,
              }),
              onCompact,
            })
            await run(shortChat, 'provider-view-1', [routedHistory, compaction])
            await run(nextTurn, 'provider-view-2', [routedHistory, compaction])
          }

          if (which === 'background') {
            const compaction = withCompaction({
              maxTokens: 100,
              background: { atTokens: 50 },
              strategy: summarizeOldest({
                summarize: async () => 'EARLIER_SUMMARY',
                keepRecentTokens: 25,
              }),
              onCompact,
            })
            await run(backgroundChat, 'background-1', [host, compaction])
            // The summary runs beside the first run. Wait until it is ready.
            for (let tries = 0; tries < 100; tries++) {
              if ((await store.get(BACKGROUND_NAMESPACE, THREAD)) !== null) {
                break
              }
              await new Promise((resolve) => setTimeout(resolve, 20))
            }
            await run(
              [
                ...backgroundChat,
                { role: 'assistant', content: 'ok' },
                { role: 'user', content: 'next' },
              ],
              'background-2',
              [host, compaction],
            )
          }

          if (which === 'native-concurrent') {
            const compaction = withCompaction({
              maxTokens: 1000,
              contextWindow: 100,
              countTokens: 'usage',
              auto: false,
              durable: true,
              native: adapter,
              onCompact,
            })
            await Promise.all([
              run(
                shortChat,
                'native-a',
                [host, compaction],
                ['RUN_A_PROMPT'],
              ).finally(() => runAFinished.release()),
              run(
                shortChat,
                'native-b',
                [host, compaction],
                ['RUN_B_PROMPT'],
              ).finally(() => runBConfigured.release()),
            ])
          }
        } catch (error) {
          return Response.json({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          })
        } finally {
          runBConfigured.release()
          runAFinished.release()
        }

        const [record] = records
        return Response.json({
          ok: true,
          bodies,
          reasons: compacted.map((info) => info.reason),
          errors,
          records,
          folded: record
            ? projectCompaction({ messages: shortChat, record })
            : undefined,
        })
      },
    },
  },
})
