import { createFileRoute } from '@tanstack/react-router'
import {
  chat,
  chatParamsFromRequestBody,
  defineAgent,
  keyedAdapter,
  maxIterations,
  toServerSentEventsResponse,
} from '@tanstack/ai'
import { memoryPersistence, withPersistence } from '@tanstack/ai-persistence'
import { z } from 'zod'
import type {
  ChatMiddleware,
  DefinedAgent,
  ReasoningRequest,
  Tool,
} from '@tanstack/ai'
import { createOpenaiChat } from '@tanstack/ai-openai'
import { openaiByok } from '@tanstack/ai-openai/byok'
import { getByokKey } from '@tanstack/ai/byok/server'
import type { ByokProvider } from '@tanstack/ai/byok'
import { LLMOCK_DEFAULT_BASE, createTextAdapter } from '@/lib/providers'
import {
  deleteLogs,
  isSubagentScenario,
  lookupFacts,
} from '@/lib/subagents-test'
import type { SubagentScenario } from '@/lib/subagents-test'

/**
 * Subagent harness. Every child is a real `chat()` on the OpenAI adapter
 * against aimock, so the child's reasoning, tool calls, and approval go
 * through the same path as an app.
 *
 * - `route`: a router picks `researcher`. The child thinks, calls a server
 *   tool, then answers.
 * - `approval`: a router picks `cleaner`. The child's tool needs approval,
 *   so the parent run ends with the child's interrupt. The resume continues
 *   the same child.
 * - `tool-approval`: like `approval`, but the parent model calls the
 *   `cleaner` tool. `withPersistence` stores the run, so the resume reads the
 *   child's interrupt and messages from the store.
 * - `tool`: no router. The parent model calls the `researcher` tool, the
 *   child answers, and the parent reads its result.
 * - `brief`: no router. The parent model writes a `task` for `researcher`,
 *   and the child's only message is that task.
 * - `limits`: like `brief`, with `limits: { maxCalls: 1 }`. The parent model
 *   calls `researcher` twice in one turn. The second call gets a tool error.
 * - `keys`: like `result`, but the page sends an `x-byok-openai` header.
 *   `subagents.keys` reads it with `getByokKey`, and `writer` builds its
 *   adapter with `ctx.keys.adapter(...)`. The child request carries that
 *   key. aimock hides `Authorization` in its journal, so the request also
 *   sends it as `x-e2e-authorization`.
 * - `result`: no router. `pricer` calls the bound `ctx.chat` with
 *   `stream: false`, so its `run` resolves to a string. The string streams as
 *   the child's text and goes back to the parent model as the result.
 * - `string-usage`: `pricer` returns only the `text` of its `ctx.chat` result,
 *   so the usage of that call reaches the parent with no chat chunks.
 * - `session`: no router. The parent model starts `researcher`, then a
 *   second `researcher` call continues it by its `sessionId`.
 *   `withPersistence` stores the child, so that call loads its transcript.
 * - `routed-brief`: a router picks `researcher` and gives it the `task` as
 *   `{ name, input }`. The child's only message is that task.
 * - `routed-usage`, `routed-usage-handoff`: a router picks `researcher`,
 *   with the `exclusive` or `handoff` strategy. `withPersistence` stores the
 *   run, and GET returns the run record so a spec can read its `usage`.
 */
/** One store per test, for scenarios whose resume is a second request. */
const stores = new Map<string, ReturnType<typeof memoryPersistence>>()
function storeFor(testId = 'manual') {
  let store = stores.get(testId)
  if (!store) {
    store = memoryPersistence()
    stores.set(testId, store)
  }
  return store
}

/** Send `Authorization` again as `x-e2e-authorization`, which aimock keeps. */
const echoAuthorization: typeof fetch = (input, init) => {
  const headers = new Headers(init?.headers)
  headers.set('x-e2e-authorization', headers.get('authorization') ?? '')
  return fetch(input, { ...init, headers })
}

function subagentsFor(
  request: Request,
  scenario: SubagentScenario,
  aimockPort: number | undefined,
  testId: string | undefined,
) {
  const child = (
    name: string,
    tools: Array<Tool>,
    model?: string,
    reasoning?: ReasoningRequest,
  ) =>
    defineAgent({
      name,
      description: `${name} agent`,
      run: (ctx) =>
        chat({
          ...createTextAdapter('openai', model, aimockPort, testId),
          messages: ctx.messages,
          threadId: ctx.threadId,
          runId: ctx.runId,
          parentRunId: ctx.parentRunId,
          subagentRunId: ctx.subagentRunId,
          resume: ctx.resume,
          tools,
          ...(reasoning ? { reasoning } : {}),
          agentLoopStrategy: maxIterations(4),
        }),
    })

  if (scenario === 'route') {
    const researcher = child(
      'researcher',
      [lookupFacts.server(({ topic }) => ({ topic, facts: ['three hearts'] }))],
      'o3',
      { level: 'high', summary: true },
    )
    return { agents: [researcher], router: () => 'researcher' }
  }
  if (scenario === 'approval' || scenario === 'tool-approval') {
    const cleaner = child('cleaner', [
      deleteLogs.server(({ folder }) => ({ deleted: folder })),
    ])
    return scenario === 'approval'
      ? { agents: [cleaner], router: () => 'cleaner' }
      : { agents: [cleaner] }
  }
  if (
    scenario === 'brief' ||
    scenario === 'limits' ||
    scenario === 'routed-brief'
  ) {
    const researcher = defineAgent({
      name: 'researcher',
      description: 'Researches one focused task',
      inputSchema: z.object({ task: z.string() }),
      run: (ctx) =>
        chat({
          ...createTextAdapter('openai', undefined, aimockPort, testId),
          messages: [{ role: 'user', content: ctx.input.task }],
          threadId: ctx.threadId,
          runId: ctx.runId,
          parentRunId: ctx.parentRunId,
          subagentRunId: ctx.subagentRunId,
          resume: ctx.resume,
        }),
    })
    // Each branch returns its own bag, so give them one agent type.
    const agents: Array<DefinedAgent> = [researcher]
    if (scenario === 'limits') {
      return { agents, limits: { maxCalls: 1 } }
    }
    if (scenario === 'brief') return { agents }
    return {
      agents,
      router: () => ({
        name: 'researcher',
        input: { task: '[subagent-brief-task] List two squid facts.' },
      }),
    }
  }
  if (scenario === 'result' || scenario === 'string-usage') {
    const pricer = defineAgent({
      name: 'pricer',
      description: 'Prices one vendor',
      inputSchema: z.object({ task: z.string() }),
      run: async (ctx) => {
        const result = await ctx.chat({
          ...createTextAdapter('openai', undefined, aimockPort, testId),
          messages: [{ role: 'user', content: ctx.input.task }],
          stream: false,
        })
        return scenario === 'result' ? result : result.text
      },
    })
    const agents: Array<DefinedAgent> = [pricer]
    return { agents }
  }
  if (scenario === 'keys') {
    const gpt = keyedAdapter(openaiByok, (key) =>
      createOpenaiChat('gpt-4o', key, {
        baseURL: `${LLMOCK_DEFAULT_BASE}/v1`,
        fetch: echoAuthorization,
        ...(testId ? { defaultHeaders: { 'X-Test-Id': testId } } : {}),
      }),
    )
    const writer = defineAgent({
      name: 'writer',
      description: 'Writes a short draft',
      inputSchema: z.object({ task: z.string() }),
      run: async (ctx) =>
        ctx.chat({
          adapter: await ctx.keys.adapter(gpt),
          messages: [{ role: 'user', content: ctx.input.task }],
          stream: false,
        }),
    })
    const agents: Array<DefinedAgent> = [writer]
    return {
      agents,
      keys: (provider: ByokProvider | string) => getByokKey(request, provider),
    }
  }
  if (scenario === 'routed-usage' || scenario === 'routed-usage-handoff') {
    const strategy: 'exclusive' | 'handoff' =
      scenario === 'routed-usage' ? 'exclusive' : 'handoff'
    return {
      agents: [child('researcher', [])],
      strategy,
      router: () => 'researcher',
    }
  }
  return { agents: [child('researcher', [])] }
}

/**
 * aimock replies are fixed, so the second `researcher` call in
 * `fixtures/subagents/session.json` cannot hold the random id of the
 * first child. It sends `sessionId: 'first-child'`. This middleware does what
 * a real model does: it copies the `subagentRunId` of the first result.
 */
function fillSessionId(): ChatMiddleware {
  let first: string | undefined
  return {
    name: 'fill-session-id',
    onAfterToolCall(_ctx, { result }) {
      if (
        first === undefined &&
        typeof result === 'object' &&
        result !== null &&
        'subagentRunId' in result &&
        typeof result.subagentRunId === 'string'
      ) {
        first = result.subagentRunId
      }
    },
    onBeforeToolCall(_ctx, { args }) {
      if (
        first === undefined ||
        typeof args !== 'object' ||
        args === null ||
        !('sessionId' in args) ||
        args.sessionId !== 'first-child'
      ) {
        return undefined
      }
      return { type: 'transformArgs', args: { ...args, sessionId: first } }
    },
  }
}

export const Route = createFileRoute('/api/subagents-test')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const query = new URL(request.url).searchParams
        const run = await storeFor(
          query.get('testId') ?? undefined,
        ).stores.runs.get(query.get('runId') ?? '')
        return Response.json(run ?? null)
      },
      POST: async ({ request }) => {
        if (request.signal?.aborted) return new Response(null, { status: 499 })
        let params
        try {
          params = await chatParamsFromRequestBody(await request.json())
        } catch (error) {
          return new Response(
            error instanceof Error ? error.message : 'Bad request',
            { status: 400 },
          )
        }

        const fp = params.forwardedProps
        const scenario = isSubagentScenario(fp.scenario) ? fp.scenario : 'route'
        const testId = typeof fp.testId === 'string' ? fp.testId : undefined
        const aimockPort =
          fp.aimockPort != null ? Number(fp.aimockPort) : undefined
        const abortController = new AbortController()

        try {
          const stream = chat({
            ...createTextAdapter('openai', undefined, aimockPort, testId),
            messages: params.messages,
            threadId: params.threadId,
            runId: params.runId,
            ...(params.parentRunId ? { parentRunId: params.parentRunId } : {}),
            ...(params.resume ? { resume: params.resume } : {}),
            subagents: subagentsFor(request, scenario, aimockPort, testId),
            // One run holds both calls, so a store per request is enough.
            ...(scenario === 'session'
              ? {
                  middleware: [
                    withPersistence(memoryPersistence()),
                    fillSessionId(),
                  ],
                }
              : {}),
            // The resume and the usage read are second requests, so the store
            // outlives one.
            ...(scenario === 'tool-approval' ||
            scenario === 'routed-usage' ||
            scenario === 'routed-usage-handoff'
              ? { middleware: [withPersistence(storeFor(testId))] }
              : {}),
            // The spec reads what the parent middleware got for the child.
            ...(scenario === 'string-usage'
              ? {
                  middleware: [
                    {
                      name: 'subagent-usage',
                      onSubagentUsage: (ctx, info) =>
                        ctx.emitCustomEvent('subagent-usage', info),
                    },
                  ],
                }
              : {}),
            agentLoopStrategy: maxIterations(4),
            abortController,
          })
          return toServerSentEventsResponse(stream, { abortController })
        } catch (error) {
          if (
            (error instanceof Error && error.name === 'AbortError') ||
            abortController.signal.aborted
          ) {
            return new Response(null, { status: 499 })
          }
          const message =
            error instanceof Error ? error.message : 'An error occurred'
          return new Response(JSON.stringify({ error: message }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
          })
        }
      },
    },
  },
})
