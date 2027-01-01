import { createFileRoute } from '@tanstack/react-router'
import { defineAgent, toolDefinition } from '@tanstack/ai'
import { createAnthropicChat } from '@tanstack/ai-anthropic'
import {
  createHarnessHost,
  defineHarness,
  definePlugin,
  durableTool,
  logIdOf,
} from '@tanstack/ai-harness'
import { permissions } from '@tanstack/ai-harness/plugins'
import { createHarnessHandler } from '@tanstack/ai-harness/server'
import { memoryLogState, memoryLogStore } from '@tanstack/ai-persistence'
import { z } from 'zod'
import type { HarnessHost, HarnessRunContext } from '@tanstack/ai-harness'
import type { LogStore } from '@tanstack/ai-persistence'

/**
 * Durable waits across two servers. Two hosts on one log backend are two
 * servers on one database, with the same harness code. Host A gets the
 * prompt. Host B gets the answers.
 *
 * - `POST .../start` with `{ scenario }` starts the turn on host A.
 *   Returns the run id and the thread id.
 *   - `approval`: the model calls `deploy`, and `permissions()` asks for an
 *     approval before the tool runs. The turn stops with an approval wait.
 *   - `expiry`: the model calls `confirm`, a durable tool that asks with
 *     `step.ask` and an `expiresAt` 2 s later. Nobody answers.
 *   - `agent-approval`: the model calls the `writer` agent as a tool, and
 *     the model of `writer` calls `deploy`. The turn stops with the approval
 *     wait of the agent. After the answer, the agent goes on, and the main
 *     model answers with the result of the agent.
 *   - `run-tool-approval`: `session.runTool({ name: 'guarded', args: {} })`
 *     stops for approval without calling the model, and resolves on host B
 *     with zero model calls and an empty resolved turn text.
 *   - `run-tool-ask`: `session.runTool({ name: 'confirm', args: {} })`
 *     waits on `step.ask`. Host A loses the log before the answer, so host B
 *     must recover the tool and finish it without calling the model.
 * - `POST .../control?runId=` goes to the handler of host B.
 * - `GET .../debug?runId=` returns what the test checks: how the first turn
 *   on host A ended, the snapshot and the transcript that host B reads from
 *   the log, the wait records of the log, and the model calls of each host.
 * - `POST .../stop?runId=` closes the hosts.
 *
 * A custom `fetch` answers with canned Anthropic streams, so no aimock
 * fixture is needed.
 */

const DUMMY_KEY = 'sk-ant-e2e-test-dummy-key'
const MODEL = 'claude-sonnet-5-5'
const NAME = 'e2e/harness-waits'
/** How long the question of the `expiry` scenario waits. */
const EXPIRY_MS = 2_000

type Scenario =
  | 'approval'
  | 'expiry'
  | 'agent-approval'
  | 'run-tool-approval'
  | 'run-tool-ask'
type AnthropicEvent = { type: string } & Record<string, unknown>

const sseOf = (events: Array<AnthropicEvent>) =>
  events
    .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join('')

const messageStart = (id: string): AnthropicEvent => ({
  type: 'message_start',
  message: {
    id,
    type: 'message',
    role: 'assistant',
    content: [],
    model: MODEL,
    stop_reason: null,
    stop_sequence: null,
    usage: { input_tokens: 5, output_tokens: 0 },
  },
})

const ending = (stopReason: string): Array<AnthropicEvent> => [
  { type: 'content_block_stop', index: 0 },
  {
    type: 'message_delta',
    delta: { stop_reason: stopReason, stop_sequence: null },
    usage: { output_tokens: 1 },
  },
  { type: 'message_stop' },
]

/** An answer that calls the tool `name` with `input`. */
const callTool = (id: string, name: string, input: object = {}) =>
  sseOf([
    messageStart(id),
    {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'tool_use', id: `toolu_${name}`, name, input: {} },
    },
    {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) },
    },
    ...ending('tool_use'),
  ])

/** An answer with the text `text`. */
const reply = (id: string, text: string) =>
  sseOf([
    messageStart(id),
    {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'text', text: '' },
    },
    {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text },
    },
    ...ending('end_turn'),
  ])

const deploy = toolDefinition({
  name: 'deploy',
  description: 'Deploy the app. Needs the approval of the user.',
  inputSchema: z.object({}),
}).server(() => Promise.resolve({ deployed: 'v2' }))

const confirm = toolDefinition({
  name: 'confirm',
  description: 'Ask the user to confirm the plan.',
  inputSchema: z.object({}),
})

/** The tool that the model calls, and its last answer, for each scenario. */
const SCRIPTS: Record<Scenario, { tool: string; done: string }> = {
  approval: { tool: 'deploy', done: 'Deployed v2.' },
  expiry: { tool: 'confirm', done: 'Nobody confirmed, so I stopped.' },
  'agent-approval': { tool: 'writer', done: 'The writer deployed v2.' },
  'run-tool-approval': { tool: 'guarded', done: 'Unexpected model call.' },
  'run-tool-ask': { tool: 'confirm', done: 'Unexpected model call.' },
}

/** The last answer of the `writer` agent. */
const WRITER_DONE = 'Writer: deployed v2.'

/**
 * A model that calls `tool` with `input` first. When the request has a tool
 * result, it answers with `done(body)`. `counter.calls` counts its requests.
 */
function scriptedModel(
  prefix: string,
  tool: string,
  input: object,
  done: (body: string) => string,
  counter: { calls: number },
) {
  const scriptedFetch: typeof fetch = async (_url, init) => {
    counter.calls += 1
    const body = typeof init?.body === 'string' ? init.body : ''
    const id = `msg_${prefix}_${counter.calls}`
    const answer = body.includes('"tool_result"')
      ? reply(id, done(body))
      : callTool(id, tool, input)
    return new Response(answer, {
      headers: { 'Content-Type': 'text/event-stream' },
    })
  }
  return createAnthropicChat(MODEL, DUMMY_KEY, { fetch: scriptedFetch })
}

/**
 * The harness of `scenario`. Its model calls the tool first. When the
 * request has a tool result, it answers with the last text. So the turn
 * goes on the same way on any host. `calls` counts the requests that reach
 * the model of this host.
 */
function harnessWith(scenario: Scenario, toolExecutions: { count: number }) {
  const script = SCRIPTS[scenario]
  const counter = { calls: 0 }
  const guarded = toolDefinition({
    name: 'guarded',
    description: 'Guarded tool that needs approval before running.',
    inputSchema: z.object({}),
    needsApproval: true,
  }).server<HarnessRunContext>((_, ctx) => {
    toolExecutions.count += 1
    return Promise.resolve({
      guarded: 'ok',
      user: ctx.context.run.user?.id ?? null,
    })
  })
  // The model of `writer` calls `deploy`. Its calls count with the main model.
  const writer = defineAgent({
    name: 'writer',
    description: 'Deploys the app.',
    run: (ctx) =>
      ctx.chat({
        adapter: scriptedModel(
          'writer',
          'deploy',
          {},
          () => WRITER_DONE,
          counter,
        ),
        tools: [deploy],
        stream: false,
      }),
  })
  // The main model answers with the text of the agent result only when it
  // got it as a tool result.
  const done = (body: string) =>
    !body.includes(WRITER_DONE) && scenario === 'agent-approval'
      ? 'The writer sent no result.'
      : script.done
  const harness = defineHarness({
    name: NAME,
    adapter: scriptedModel(
      'waits',
      script.tool,
      scenario === 'agent-approval' ? { prompt: 'Deploy the app.' } : {},
      done,
      counter,
    ),
    tools: [deploy, guarded],
    expose: { tools: ['guarded'] },
    subagents: { agents: [writer] },
    plugins: () => [
      permissions({ rules: [{ tool: 'deploy', decision: 'ask' }] }),
      definePlugin({
        name: 'e2e/confirm',
        setup: () => ({
          tools: [
            durableTool(confirm, async (_args, { step }) => {
              const ok = await step.ask({
                name: 'confirm',
                message: 'Go on with the plan?',
                schema: z.boolean(),
                ...(scenario === 'expiry'
                  ? { expiresAt: Date.now() + EXPIRY_MS }
                  : {}),
              })
              return { confirmed: ok }
            }),
          ],
        }),
      }),
    ],
  })
  return { harness, counter }
}

/** Wait and recovery records, plus any text after the initial operation. */
async function readLogDetails(
  log: LogStore,
  threadId: string,
  initialOperationId: string,
) {
  const logId = logIdOf({ logId: threadId })
  const records: Array<Record<string, unknown>> = []
  let resolveText = ''
  let after = 0
  for (;;) {
    const page = await log.read({ logId, after, limit: 256 })
    if (page.length === 0) return { records, resolveText }
    for (const entry of page) {
      after = entry.seq
      const { type } = entry.record
      if (
        type === 'harness.interrupt' ||
        type === 'harness.interrupt.end' ||
        type === 'harness.wait' ||
        type === 'harness.wait.settled' ||
        (type === 'harness.input.applied' &&
          entry.record.inputId === 'ask-tool')
      ) {
        records.push(entry.record)
      }
      if (
        type === 'harness.event' &&
        entry.record.operationId !== initialOperationId
      ) {
        const event = entry.record.event as
          | { type?: unknown; delta?: unknown }
          | undefined
        if (
          event?.type === 'TEXT_MESSAGE_CONTENT' &&
          typeof event.delta === 'string'
        ) {
          resolveText += event.delta
        }
      }
    }
  }
}

/** The text of each message of the transcript. */
const textsOf = (messages: Array<{ role: string; content: unknown }>) =>
  messages.map((message) => ({
    role: message.role,
    text:
      typeof message.content === 'string'
        ? message.content
        : JSON.stringify(message.content),
  }))

interface Run {
  threadId: string
  initialOperationId: string
  hostB: HarnessHost
  log: LogStore
  a: ReturnType<typeof harnessWith>
  b: ReturnType<typeof harnessWith>
  toolExecutions: { count: number }
  handlerB: (request: Request) => Promise<Response>
  /** How the first turn of host A ended. */
  turn: { text?: string; interrupts?: number; error?: string }
  stop: () => Promise<void>
}

// ponytail: the runs that did not stop yet, kept in memory by run id.
const runs = new Map<string, Run>()
/** A run that nobody stops ends after this time. */
const RUN_TTL_MS = 60_000

const errorOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error)

async function start(request: Request) {
  const { scenario }: { scenario: Scenario } = await request.json()
  const runId = crypto.randomUUID()
  const threadId = `e2e-harness-waits-${scenario}-${runId}`
  let clockOffset = 0
  const logState = memoryLogState({ now: () => Date.now() + clockOffset })
  const log = memoryLogStore({ state: logState })
  const hostA = createHarnessHost({ persistence: { stores: { log } } })
  const hostB = createHarnessHost({
    persistence: { stores: { log: memoryLogStore({ state: logState }) } },
  })
  const toolExecutions = { count: 0 }
  const a = harnessWith(scenario, toolExecutions)
  const b = harnessWith(scenario, toolExecutions)
  try {
    const owner = await hostA.open(a.harness, { threadId })
    const handlerB = createHarnessHandler({
      host: hostB,
      harness: b.harness,
      // A named approver answers a tool that host A started without a user.
      openAccess:
        scenario === 'run-tool-approval' ? { user: { id: 'approver' } } : true,
    })
    const turn: Run['turn'] = {}
    const operation =
      scenario === 'run-tool-approval'
        ? owner.runTool({ name: 'guarded', args: {} })
        : scenario === 'run-tool-ask'
          ? owner.runTool({ name: 'confirm', args: {}, inputId: 'ask-tool' })
          : owner.send(`[harness-waits] ${scenario}`)
    operation.then(
      (result) => {
        turn.text = result.text
        turn.interrupts = result.interrupts?.length ?? 0
      },
      (error: unknown) => {
        turn.error = errorOf(error)
      },
    )
    const stop = async () => {
      if (!runs.delete(runId)) return
      await owner.close()
      await hostA.close()
      await hostB.close()
    }
    runs.set(runId, {
      threadId,
      initialOperationId: operation.id,
      hostB,
      log,
      a,
      b,
      toolExecutions,
      handlerB: (request) => {
        // Expire A's ownership before B answers. Otherwise B forwards
        // the answer to A and the original call never restarts.
        if (scenario === 'run-tool-ask') clockOffset += 60_000
        return handlerB(request)
      },
      turn,
      stop,
    })
    setTimeout(() => void stop(), RUN_TTL_MS)
    return Response.json({ runId, threadId })
  } catch (error) {
    await hostA.close()
    await hostB.close()
    return Response.json({ error: errorOf(error) })
  }
}

async function debug(run: Run) {
  // Host B reads the thread from the log, as any server can.
  const view = await run.hostB.observe(run.b.harness, {
    threadId: run.threadId,
  })
  const snapshot = await view.snapshot()
  const { records, resolveText } = await readLogDetails(
    run.log,
    run.threadId,
    run.initialOperationId,
  )
  return Response.json({
    turn: run.turn,
    status: snapshot.status,
    pendingWaits: snapshot.pendingWaits,
    transcript: textsOf(await view.transcript()),
    records,
    resolveText,
    toolExecutions: run.toolExecutions.count,
    modelCallsA: run.a.counter.calls,
    modelCallsB: run.b.counter.calls,
  })
}

export const Route = createFileRoute('/api/harness-waits/$')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const url = new URL(request.url)
        const route = url.pathname.split('/').at(-1)
        if (route === 'start') return start(request)
        const run = runs.get(url.searchParams.get('runId') ?? '')
        if (!run) return Response.json({ error: 'No such run.' })
        if (route === 'control') return run.handlerB(request)
        if (route === 'stop') {
          await run.stop()
          return Response.json({ stopped: true })
        }
        return Response.json({ error: `No route ${route}.` }, { status: 404 })
      },
      GET: async ({ request }) => {
        const url = new URL(request.url)
        const run = runs.get(url.searchParams.get('runId') ?? '')
        if (!run) return Response.json({ error: 'No such run.' })
        try {
          return await debug(run)
        } catch (error) {
          return Response.json({ error: errorOf(error) })
        }
      },
    },
  },
})
