import { createFileRoute } from '@tanstack/react-router'
import { defineAgent, sandboxStatusActivity } from '@tanstack/ai'
import { createOpenaiChat } from '@tanstack/ai-openai'
import {
  retryTransientErrors,
  configOption,
  createHarnessHost,
  defineCommand,
  defineHarness,
  definePlugin,
  durableTool,
  membersOnly,
} from '@tanstack/ai-harness'
import { compact } from '@tanstack/ai-harness/plugins'
import { createHarnessHandler } from '@tanstack/ai-harness/server'
import { createSessionView } from '@tanstack/ai-harness/view'
import { mcp } from '@tanstack/ai-mcp/harness'
import { memoryLogStore, memoryPersistence } from '@tanstack/ai-persistence'
import { z } from 'zod'
import {
  askName,
  deploy,
  deployProgress,
  deployWithProgress,
  probe,
  slowBuild,
  startSandboxes,
  whoami,
} from '@/lib/harness-protocol-tools'
import { createImageAdapter } from '@/lib/media-providers'
import { createTextAdapter } from '@/lib/providers'
import type { ModelMessage } from '@tanstack/ai'
import type {
  FinishContext,
  HarnessRunContext,
  ProjectOptions,
} from '@tanstack/ai-harness'

/**
 * The harness session protocol behind `createHarnessHandler`. The main
 * model is the OpenAI adapter against aimock. The aimock port and test id
 * come from headers, so one handler serves every test. The model can call
 * `painter`, which makes one image with the OpenAI image adapter. The
 * harness keeps that image, and the uploads, in memory.
 */
// The users of the specs, by bearer token. `e2e`, `bob`, and `carol` are in
// one tenant, so a spec can share a thread between them. `mallory` is in
// another tenant.
const users = new Map([
  ['Bearer e2e-token', { id: 'e2e', tenantId: 'e2e' }],
  ['Bearer e2e-token-bob', { id: 'bob', tenantId: 'e2e' }],
  ['Bearer e2e-token-carol', { id: 'carol', tenantId: 'e2e' }],
  ['Bearer e2e-token-mallory', { id: 'mallory', tenantId: 'other' }],
])
const getUser = ({ request }: { request: Request }) =>
  users.get(request.headers.get('authorization') ?? '') ?? null
// Test only: each user may do each action on each thread of their tenant.
// The host checks the tenant before it calls `isAllowed`.
const tenantAccess = { getUser, rules: { isAllowed: () => true } }
// One host for every test. Each test uses its own thread ids.
const host = createHarnessHost({
  persistence: memoryPersistence(),
  access: tenantAccess,
})
// A durable host: a session log. A request picks it with the
// `x-harness-durable: 1` header. Host access keeps the owner and the members
// of each thread in `stores.sessions`.
const { sessions } = memoryPersistence().stores
const durableHost = createHarnessHost({
  persistence: { stores: { log: memoryLogStore(), sessions } },
  access: tenantAccess,
})
// Only the members of a thread may use it. A request picks this host with
// the `x-harness-access: members` header.
const membersHost = createHarnessHost({
  persistence: memoryPersistence(),
  access: { getUser, rules: membersOnly() },
})
// A host that closes a session as soon as no handle holds it and it is idle.
// A request picks it with the `x-harness-idle: close` header, so a read
// after a turn finds a closed session.
const idleHost = createHarnessHost({
  persistence: memoryPersistence(),
  access: tenantAccess,
  lifecycle: { closeIdleSessionsAfterMs: 0 },
})
// On the durable host, an `app.signal` record that a client appends becomes
// a user message. The host without a log does not read it.
const signalProject: ProjectOptions = {
  record: ({ messages, record }) =>
    record.type === 'app.signal' && typeof record.text === 'string'
      ? [...messages, { role: 'user', content: record.text }]
      : [...messages],
}

// The `drafter` and `slowBuild` of each test wait until the test sends the
// `release` command, so the test can act while they wait.
// ponytail: one gate per test id, kept for the life of the server.
const drafterGates = new Map<
  string,
  { open: () => void; opened: Promise<void> }
>()
function drafterGate(testId: string) {
  let entry = drafterGates.get(testId)
  if (!entry) {
    let open = () => {}
    const opened = new Promise<void>((resolve) => {
      open = resolve
    })
    entry = { open, opened }
    drafterGates.set(testId, entry)
  }
  return entry
}

function harnessFor(request: Request) {
  const testId = request.headers.get('x-test-id') ?? 'default'
  const port = Number(request.headers.get('x-aimock-port') ?? '4010')
  const painter = defineAgent({
    name: 'painter',
    description: 'Paints one image',
    inputSchema: z.object({ prompt: z.string() }),
    run: async (ctx) => {
      await ctx.generateImage({
        adapter: createImageAdapter('openai', port, testId),
        prompt: ctx.input.prompt,
      })
      return 'Painted one image.'
    },
  })
  // `x-harness-turn` picks the turn hooks for a test.
  const turnMode = request.headers.get('x-harness-turn')
  const reminder = '[harness-finish] reminder: post the answer'
  const turn =
    turnMode === 'retry'
      ? { onModelError: retryTransientErrors({ baseDelayMs: 1 }) }
      : turnMode === 'finish'
        ? {
            beforeFinish: ({ messages }: FinishContext) =>
              messages.some((message) => message.content === reminder)
                ? undefined
                : { messages: [{ role: 'user' as const, content: reminder }] },
          }
        : turnMode === 'ephemeral'
          ? {
              // The transcript never gets an ephemeral reminder, so the hook
              // counts its cycles to send it once.
              beforeFinish: ({ cycle }: FinishContext) =>
                cycle === 0
                  ? {
                      ephemeral: [{ role: 'user' as const, content: reminder }],
                    }
                  : undefined,
            }
          : undefined
  // The retry test needs the harness to see the 503, so the SDK must not retry.
  const adapter =
    turnMode === 'retry'
      ? createOpenaiChat('gpt-4o', 'sk-e2e-test-dummy-key', {
          baseURL: `http://127.0.0.1:${port}/v1`,
          defaultHeaders: { 'X-Test-Id': testId },
          maxRetries: 0,
        })
      : createTextAdapter('openai', undefined, port, testId).adapter
  // `x-harness-mcp: 1` connects the `api.mcp-input-server` route. Its
  // `ask_city` tool asks the user for a city by MCP elicitation.
  // `x-harness-mcp: 2025` connects the spec 2025 `api.mcp-legacy-input-server`
  // route. Its `book_trip` tool asks twice in one call.
  const mcpMode = request.headers.get('x-harness-mcp')
  const servers =
    mcpMode === '1'
      ? [
          mcp({
            servers: {
              weather: {
                type: 'http',
                url: new URL('/api/mcp-input-server', request.url).href,
              },
            },
          }),
        ]
      : mcpMode === '2025'
        ? [
            mcp({
              servers: {
                trips: {
                  type: 'http',
                  url: new URL('/api/mcp-legacy-input-server', request.url)
                    .href,
                },
              },
            }),
          ]
        : []
  const harness = defineHarness({
    name: 'e2e/protocol',
    adapter,
    durability: { addRecordsToModelContext: signalProject },
    // App data in the session index entry: the context items a user pinned
    // in the composer. Each write over `POST sessions` checks it.
    metadataSchema: z.object({ chips: z.array(z.string()) }),
    // Models a thread can pick with `configure`. aimock answers both, and
    // its journal shows which model id a turn sent.
    models: {
      fast: createTextAdapter('openai', 'gpt-4o-mini', port, testId).adapter,
      strong: createTextAdapter('openai', 'gpt-4.1', port, testId).adapter,
    },
    ...(turn ? { turn } : {}),
    tools: [
      deploy.server(async ({ env }) => ({ deployed: env })),
      // The input's context, from `forwardedProps` on POST run, and the
      // thread that the harness gives each tool call.
      probe.server(async (_input, toolContext) => ({
        context: toolContext?.context ?? null,
        threadId: toolContext?.threadId ?? null,
      })),
      // It supports `detach`, so a client can move it to the background,
      // and it stops when the turn is cancelled.
      slowBuild.server((_input, toolContext) => {
        const stopped = new Promise<{ built: string }>((resolve) =>
          toolContext?.abortSignal?.addEventListener(
            'abort',
            () => resolve({ built: 'stopped' }),
            { once: true },
          ),
        )
        const work = Promise.race([
          drafterGate(testId).opened.then(() => ({
            built: '[harness-background-done]',
          })),
          stopped,
        ])
        const detach = toolContext?.detach
        return detach ? Promise.race([work, detach(work)]) : work
      }),
      // Sends step 1, then step 2, of one `deploy.progress` activity. Both
      // steps have the same id, so the second one replaces the first.
      deployWithProgress.server((_input, toolContext) => {
        for (const step of [1, 2]) {
          toolContext?.emitActivity?.(deployProgress, 'deploy-progress', {
            step,
            total: 2,
          })
        }
        return { deployed: true }
      }),
      // Sends two `sandbox.status` rows with different ids: the older one
      // is ready, the newer one starts. `/compact` keeps only the newer one.
      startSandboxes.server((_input, toolContext) => {
        toolContext?.emitActivity?.(sandboxStatusActivity, 'sandbox-run-1', {
          status: 'ready',
          provider: 'e2e',
        })
        toolContext?.emitActivity?.(sandboxStatusActivity, 'sandbox-run-2', {
          status: 'starting',
          provider: 'e2e',
        })
        return { started: 2 }
      }),
    ],
    subagents: { agents: [painter] },
    agents: [
      defineAgent({
        name: 'echo',
        description: 'Echoes its input',
        inputSchema: z.object({ text: z.string() }),
        run: async (ctx) => ctx.input.text,
      }),
      defineAgent({
        name: 'drafter',
        description: 'Drafts a post when the test releases it',
        inputSchema: z.object({ topic: z.string() }),
        run: async (ctx) => {
          await drafterGate(testId).opened
          // A first run starts from the topic. A follow-up run continues the
          // drafter's own transcript, which ends with the follow-up.
          return ctx.chat({
            adapter: createTextAdapter('openai', undefined, port, testId)
              .adapter,
            messages:
              ctx.messages.length > 0
                ? ctx.messages
                : [{ role: 'user', content: ctx.input.topic }],
          })
        },
      }),
    ],
    expose: {
      agents: ['echo', 'drafter'],
      settings: ['model', 'instructions', 'cwd'],
      config: ['tone'],
      // `undo` lets a client revert and unrevert the transcript. `compact`
      // replaces the transcript with a summary.
      commands: ['greet', 'release', 'undo', 'compact'],
      // A client runs `probe` with no model, and adds `app.signal` records.
      tools: ['probe'],
      records: ['app.signal'],
    },
    plugins: () => [
      ...servers,
      // `/compact` gets its summary from the aimock model of this test.
      compact({ adapter }),
      // The user who started the run, as its tools see it.
      definePlugin({
        name: 'e2e/whoami',
        setup: () => ({
          tools: [
            whoami.server<HarnessRunContext>(async (_input, toolContext) => ({
              id: toolContext.context.run.user?.id ?? null,
            })),
          ],
        }),
      }),
      // A tool that waits for an answer, so a turn stays running. The log
      // keeps the question, so any server takes the answer.
      definePlugin({
        name: 'e2e/ask',
        setup: () => ({
          tools: [
            durableTool(askName, async (_args, { step }) => ({
              name: await step.ask({
                name: 'name',
                message: 'What is your name?',
                schema: z.string(),
              }),
            })),
          ],
        }),
      }),
      definePlugin({
        name: 'e2e/settings',
        setup: () => ({
          config: {
            tone: configOption.select({
              options: ['plain', 'warm'],
              default: 'plain',
            }),
          },
          commands: {
            greet: defineCommand({
              description: 'Say hello',
              run: () => 'hello',
            }),
          },
        }),
      }),
      // Lets the `drafter` of this test make its model call.
      definePlugin({
        name: 'e2e/drafter',
        setup: () => ({
          commands: {
            release: defineCommand({
              description: 'Let the drafter go on',
              run: () => {
                drafterGate(testId).open()
                return 'released'
              },
            }),
          },
        }),
      }),
    ],
  })
  const isMembersOnly = request.headers.get('x-harness-access') === 'members'
  const isDurable = request.headers.get('x-harness-durable') === '1'
  const isIdleClose = request.headers.get('x-harness-idle') === 'close'
  return {
    harness,
    host: isMembersOnly
      ? membersHost
      : isDurable
        ? durableHost
        : isIdleClose
          ? idleHost
          : host,
  }
}

// A request with the `x-harness-streams: <key>` header gets a handler with
// the signal of that key. `POST .../close-streams` with the same header
// aborts it, as a server that stops.
// ponytail: one controller per key, kept for the life of the server.
const streamClosers = new Map<string, AbortController>()
function streamCloser(key: string) {
  let closer = streamClosers.get(key)
  if (!closer) {
    closer = new AbortController()
    streamClosers.set(key, closer)
  }
  return closer
}

function handlerFor(request: Request) {
  const { harness, host: hostOf } = harnessFor(request)
  const streams = request.headers.get('x-harness-streams')
  // The `access.getUser` of the host reads the user of each request.
  return createHarnessHandler({
    ...(streams ? { signal: streamCloser(streams).signal } : {}),
    host: hostOf,
    harness,
    // Each request makes a new handler, so a fixed secret keeps a signed URL
    // working on the next request.
    media: { secret: 'e2e-media-secret-of-32-bytes-or-more' },
    // `x-harness-refused: not_found` answers a refused thread as a missing one.
    ...(request.headers.get('x-harness-refused') === 'not_found'
      ? { refusedThread: 'not_found' as const }
      : {}),
  })
}

/**
 * Test only: `POST .../close-streams` aborts the signal of the key in the
 * `x-harness-streams` header. So the handlers of that key end their streams.
 */
function closeStreams(request: Request) {
  if (!getUser({ request })) {
    return Response.json({ error: 'unauthorized' }, { status: 401 })
  }
  const key = request.headers.get('x-harness-streams')
  if (!key) {
    return Response.json(
      { error: 'x-harness-streams is required' },
      { status: 400 },
    )
  }
  streamCloser(key).abort()
  return new Response(null, { status: 204 })
}

/**
 * Test only: `POST .../fork` with `{ threadId, newThreadId, at? }` forks a
 * thread with `host.fork` and answers with the transcript of the new thread.
 * The handler forks with `POST .../sessions`, which picks the new thread id.
 * Here the test picks it, so a test can fork onto a thread that has messages.
 */
async function forkThread(request: Request) {
  const user = getUser({ request })
  if (!user) return Response.json({ error: 'unauthorized' }, { status: 401 })
  const { harness, host: hostOf } = harnessFor(request)
  const body: { threadId: string; newThreadId: string; at?: string } =
    await request.json()
  try {
    const forked = await hostOf.fork(harness, { ...body, user })
    return Response.json({ transcript: await forked.transcript() })
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : String(error) },
      { status: 400 },
    )
  }
}

/**
 * Test only: `POST .../seed` with `{ threadId, messages }` seeds a thread
 * with `session.seed` and answers with the receipt. The handler has no seed
 * route: an app calls `seed` from its own server code.
 */
async function seedThread(request: Request) {
  const user = getUser({ request })
  if (!user) return Response.json({ error: 'unauthorized' }, { status: 401 })
  const { harness, host: hostOf } = harnessFor(request)
  const body: { threadId: string; messages: Array<ModelMessage> } =
    await request.json()
  const session = await hostOf.open(harness, { threadId: body.threadId, user })
  try {
    return Response.json(await session.seed({ messages: body.messages }))
  } finally {
    await session.close()
  }
}

/**
 * Test only: `GET .../view-activities?threadId=` opens the thread, makes a
 * new session view of it, and answers with the activities of the view when
 * it is ready. On the `x-harness-idle: close` host, the session closed after
 * its turn, so the open loads the thread from the log.
 */
async function viewActivities(request: Request) {
  const user = getUser({ request })
  if (!user) return Response.json({ error: 'unauthorized' }, { status: 401 })
  const threadId = new URL(request.url).searchParams.get('threadId')
  if (!threadId) {
    return Response.json({ error: 'threadId is required' }, { status: 400 })
  }
  const { harness, host: hostOf } = harnessFor(request)
  const session = await hostOf.open(harness, { threadId, user })
  const view = createSessionView(session)
  try {
    await view.ready
    return Response.json(view.store.get().activities)
  } finally {
    view.dispose()
    await session.close()
  }
}

export const Route = createFileRoute('/api/harness-protocol/$')({
  server: {
    handlers: {
      GET: ({ request }) =>
        new URL(request.url).pathname.endsWith('/view-activities')
          ? viewActivities(request)
          : handlerFor(request)(request),
      POST: ({ request }) => {
        const { pathname } = new URL(request.url)
        if (pathname.endsWith('/fork')) return forkThread(request)
        if (pathname.endsWith('/seed')) return seedThread(request)
        if (pathname.endsWith('/close-streams')) return closeStreams(request)
        return handlerFor(request)(request)
      },
    },
  },
})
